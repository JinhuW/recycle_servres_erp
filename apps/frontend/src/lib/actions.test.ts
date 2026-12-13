import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionItem, ActionStatus } from '@recycle-erp/shared';
import {
  actionsApi, applyOrder, archiveAfterChange, linkPath, matchesAssignee, moveCard, pollIsFresh, sendMove, slotFromRects, toColumns, undoMove, upsertCard,
} from './actions';
import { ApiError } from './api';
import { matchActionCard, pathToDesktopView } from './route';

const card = (id: string, status: ActionStatus, position: number, extra: Partial<ActionItem> = {}): ActionItem => ({
  id, title: id, description: null, status, position, priority: 'normal', dueDate: null,
  assignee: null, createdBy: null, link: null, noteCount: 0,
  completedAt: status === 'done' ? '2026-11-01T00:00:00Z' : null,
  createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', canRemove: true, ...extra,
});
const ids = (items: ActionItem[], s: ActionStatus) => toColumns(items)[s].map(i => i.id);
const board = [card('a', 'todo', 0), card('b', 'todo', 1), card('c', 'todo', 2), card('d', 'done', 0)];

describe('toColumns', () => {
  it('groups by column and orders by position', () => {
    const cols = toColumns([card('x', 'todo', 2), card('y', 'todo', 0), card('z', 'blocked', 0)]);
    expect(cols.todo.map(i => i.id)).toEqual(['y', 'x']);
    expect(cols.blocked.map(i => i.id)).toEqual(['z']);
    expect(cols.in_progress).toEqual([]);
  });
});

describe('moveCard', () => {
  it('reorders inside a column', () => {
    const next = moveCard(board, 'c', 'todo', 'a');
    expect(ids(next, 'todo')).toEqual(['c', 'a', 'b']);
    expect(toColumns(next).todo.map(i => i.position)).toEqual([0, 1, 2]);
  });

  it('moves across columns, to the bottom without a beforeId', () => {
    const next = moveCard(board, 'a', 'done', null);
    expect(ids(next, 'todo')).toEqual(['b', 'c']);
    expect(ids(next, 'done')).toEqual(['d', 'a']);
    expect(toColumns(next).todo.map(i => i.position)).toEqual([0, 1]);
  });

  it('lands at the bottom when beforeId is not in the column', () => {
    expect(ids(moveCard(board, 'a', 'done', 'gone'), 'done')).toEqual(['d', 'a']);
  });

  it('stamps completion on entering Done and clears it on leaving', () => {
    const done = moveCard(board, 'a', 'done', null).find(i => i.id === 'a')!;
    expect(done.completedAt).not.toBeNull();
    const back = moveCard(board, 'd', 'blocked', null).find(i => i.id === 'd')!;
    expect(back.completedAt).toBeNull();
    // Reordering inside Done keeps the original stamp.
    const kept = moveCard(board, 'd', 'done', null).find(i => i.id === 'd')!;
    expect(kept.completedAt).toBe('2026-11-01T00:00:00Z');
  });

  it('leaves the board alone for an unknown card', () => {
    expect(moveCard(board, 'nope', 'done', null)).toEqual(board);
  });
});

describe('applyOrder', () => {
  it('takes the server order for the columns it names', () => {
    const next = applyOrder(board, { todo: ['c', 'b'], done: ['a', 'd'] });
    expect(ids(next, 'todo')).toEqual(['c', 'b']);
    expect(ids(next, 'done')).toEqual(['a', 'd']);
  });

  it('keeps the same object for a card that did not move', () => {
    const next = applyOrder(board, { done: ['d'] });
    expect(next[3]).toBe(board[3]);
  });
});

describe('undoMove', () => {
  it('puts back only the card whose move failed', () => {
    const start = [card('a', 'todo', 0), card('b', 'todo', 1)];
    const b = start[1];
    const afterFirst = applyOrder(moveCard(start, 'a', 'done', null), { todo: ['b'], done: ['a'] });
    const optimistic = moveCard(afterFirst, 'b', 'done', null);
    expect(ids(optimistic, 'done')).toEqual(['a', 'b']);
    const undone = undoMove(optimistic, b);
    expect(ids(undone, 'done')).toEqual(['a']);
    expect(ids(undone, 'todo')).toEqual(['b']);
    const back = undone.find(i => i.id === 'b')!;
    expect(back.position).toBe(1);
    expect(back.completedAt).toBeNull();
  });

  it('keeps what else changed on the card, and ignores a card that has left', () => {
    const b = card('b', 'todo', 1);
    const renamed = [{ ...card('b', 'blocked', 0), title: 'renamed' }];
    expect(undoMove(renamed, b)[0]).toMatchObject({ title: 'renamed', status: 'todo', position: 1 });
    const others = [card('a', 'todo', 0)];
    expect(undoMove(others, b)).toEqual(others);
  });
});

describe('upsertCard', () => {
  const u1 = { id: 'u1', name: 'One' };
  const u2 = { id: 'u2', name: 'Two' };
  const mine = [card('a', 'todo', 0, { assignee: u1 }), card('b', 'todo', 1, { assignee: u1 })];

  it("leaves out a new card that is not the filter's", () => {
    expect(upsertCard(mine, card('n', 'todo', 0, { assignee: u2 }), 'me', 'u1')).toEqual(mine);
  });

  it('drops a card reassigned away from the filter', () => {
    const next = upsertCard(mine, { ...mine[0], assignee: u2 }, 'me', 'u1');
    expect(next.map(i => i.id)).toEqual(['b']);
    expect(upsertCard(mine, { ...mine[0], assignee: null }, 'u1', 'u9').map(i => i.id)).toEqual(['b']);
  });

  it('puts a matching new card on top and replaces one in place', () => {
    const added = upsertCard(mine, card('n', 'todo', 0, { assignee: u1 }), 'me', 'u1');
    expect(added.map(i => i.id)).toEqual(['n', 'a', 'b']);
    const edited = upsertCard(mine, { ...mine[1], title: 'renamed' }, 'u1', null);
    expect(edited.map(i => i.title)).toEqual(['a', 'renamed']);
    expect(upsertCard(mine, card('n', 'todo', 0, { assignee: u2 }), 'all', 'u1')).toHaveLength(3);
  });

  it('matches a card to each kind of filter', () => {
    const theirs = { assignee: u2 };
    const nobodys = { assignee: null };
    expect(matchesAssignee(theirs, 'all', null)).toBe(true);
    expect(matchesAssignee(nobodys, 'all', null)).toBe(true);
    expect(matchesAssignee(nobodys, 'none', 'u1')).toBe(true);
    expect(matchesAssignee(theirs, 'none', 'u1')).toBe(false);
    expect(matchesAssignee(theirs, 'u2', 'u1')).toBe(true);
    expect(matchesAssignee(theirs, 'u1', 'u1')).toBe(false);
    expect(matchesAssignee(theirs, 'me', 'u2')).toBe(true);
    expect(matchesAssignee(theirs, 'me', 'u1')).toBe(false);
    expect(matchesAssignee(theirs, 'me', null)).toBe(false);
    expect(matchesAssignee(nobodys, 'me', null)).toBe(false);
  });
});

describe('sendMove', () => {
  const hooks = () => ({ optimistic: vi.fn(), landed: vi.fn(), revert: vi.fn(), reload: vi.fn(), failed: vi.fn() });
  const order = { todo: ['x'] };
  const stubServer = (answer: () => Promise<{ ok: true; order: typeof order }>) => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn() });
    return vi.spyOn(actionsApi, 'move').mockImplementation(answer);
  };
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('moves a card on the board at once and applies the server order', async () => {
    const move = stubServer(async () => ({ ok: true, order }));
    const h = hooks();
    await sendMove('x', 'todo', null, { onBoard: true, belongs: true }, h);
    expect(move).toHaveBeenCalledWith('x', 'todo', null);
    expect(h.optimistic).toHaveBeenCalledOnce();
    expect(h.landed).toHaveBeenCalledWith(order);
    expect(h.reload).not.toHaveBeenCalled();
  });

  it('sends the move for a card the board does not hold, and rereads the board when it belongs there', async () => {
    const move = stubServer(async () => ({ ok: true, order }));
    const h = hooks();
    await sendMove('x', 'todo', null, { onBoard: false, belongs: true }, h);
    expect(move).toHaveBeenCalledWith('x', 'todo', null);
    expect(h.optimistic).not.toHaveBeenCalled();
    expect(h.landed).not.toHaveBeenCalled();
    expect(h.reload).toHaveBeenCalledOnce();
  });

  it('leaves the board alone after moving a card outside its filter', async () => {
    const move = stubServer(async () => ({ ok: true, order }));
    const h = hooks();
    expect(await sendMove('x', 'done', null, { onBoard: false, belongs: false }, h)).toBe(true);
    expect(move).toHaveBeenCalledOnce();
    expect(h.reload).not.toHaveBeenCalled();
  });

  it('puts a card on the board back when the move is refused', async () => {
    stubServer(async () => { throw new ApiError(409, 'no'); });
    const h = hooks();
    await sendMove('x', 'todo', null, { onBoard: true, belongs: true }, h);
    expect(h.failed).toHaveBeenCalledOnce();
    expect(h.revert).toHaveBeenCalledOnce();
    expect(h.reload).toHaveBeenCalledOnce();
  });

  it('reports a refused move of an off-board card without touching the board', async () => {
    const gone = new ApiError(404, 'gone');
    stubServer(async () => { throw gone; });
    const h = hooks();
    expect(await sendMove('x', 'todo', null, { onBoard: false, belongs: true }, h)).toBe(false);
    expect(h.failed).toHaveBeenCalledWith(gone);
    expect(h.revert).not.toHaveBeenCalled();
    expect(h.reload).not.toHaveBeenCalled();
  });
});

describe('archiveAfterChange', () => {
  const archive = [card('a', 'done', 0), card('b', 'done', 1), card('c', 'done', 2)];

  it('drops a card moved out of Done and keeps the rest in order', () => {
    const next = archiveAfterChange(archive, card('b', 'todo', 0));
    expect(next.map(i => i.id)).toEqual(['a', 'c']);
  });

  it('redraws a card still done in place', () => {
    const next = archiveAfterChange(archive, card('b', 'done', 1, { title: 'renamed' }));
    expect(next.map(i => i.id)).toEqual(['a', 'b', 'c']);
    expect(next[1]!.title).toBe('renamed');
  });

  it('adds nothing for a card it did not hold', () => {
    expect(archiveAfterChange(archive, card('z', 'done', 0))).toEqual(archive);
    expect(archiveAfterChange(archive, card('z', 'todo', 0))).toEqual(archive);
  });
});

describe('slotFromRects', () => {
  const rects = [{ id: 'a', top: 0, bottom: 40 }, { id: 'b', top: 50, bottom: 90 }];
  it('drops above the first card whose middle is below the pointer', () => {
    expect(slotFromRects(rects, 10)).toBe('a');
    expect(slotFromRects(rects, 30)).toBe('b');
    expect(slotFromRects(rects, 80)).toBeNull();
    expect(slotFromRects([], 10)).toBeNull();
  });
});

describe('pollIsFresh', () => {
  it('drops a poll that started before the last change or lands mid-drag', () => {
    expect(pollIsFresh(200, 100, false)).toBe(true);
    expect(pollIsFresh(100, 200, false)).toBe(false);
    expect(pollIsFresh(200, 100, true)).toBe(false);
    // The reread a change asks for starts in the same millisecond.
    expect(pollIsFresh(200, 200, false)).toBe(true);
  });
});

describe('links and routes', () => {
  it('maps each record type to its page', () => {
    expect(linkPath({ type: 'po', id: 'PO-1' })).toBe('/purchase-orders/PO-1');
    expect(linkPath({ type: 'ws', id: 'WS-9' })).toBe('/leads/website/WS-9');
    expect(linkPath({ type: 'lot', id: null })).toBeNull();
  });

  it('routes the board, its archive and a card to the Actions view', () => {
    expect(pathToDesktopView('/actions')).toBe('actions');
    expect(pathToDesktopView('/actions/archive')).toBe('actions');
    expect(pathToDesktopView('/actions/TK-1001')).toBe('actions');
    expect(matchActionCard('/actions/TK-1001')).toBe('TK-1001');
    expect(matchActionCard('/actions/archive')).toBeNull();
  });
});
