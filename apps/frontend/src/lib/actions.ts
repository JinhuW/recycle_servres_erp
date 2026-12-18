import { useSyncExternalStore } from 'react';
import {
  ACTION_STATUSES,
  type ActionColumnOrder, type ActionEvent, type ActionItem, type ActionLink, type ActionLinkTarget,
  type ActionLinkType, type ActionPriority, type ActionStatus, type AccessKey,
} from '@recycle-erp/shared';
import { api } from './api';

export type {
  ActionColumnOrder, ActionEvent, ActionItem, ActionLink, ActionLinkTarget, ActionLinkType, ActionPriority, ActionStatus,
};

const BASE = '/api/actions';

export type ActionDraft = {
  title: string;
  description: string | null;
  priority: ActionPriority;
  dueDate: string | null;
  assigneeId: string | null;
  link: { type: ActionLinkType; id: string } | null;
};

export const actionsApi = {
  board: (assignee?: string) =>
    api.get<{ items: ActionItem[] }>(assignee && assignee !== 'all' ? `${BASE}?assignee=${encodeURIComponent(assignee)}` : BASE),
  archive: (cursor?: string | null) =>
    api.get<{ items: ActionItem[]; nextCursor: string | null }>(`${BASE}/archive${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`),
  mine: (limit = 5) => api.get<{ count: number; items: ActionItem[] }>(`${BASE}/mine?limit=${limit}`),
  byRecord: (type: ActionLinkType, id: string) =>
    api.get<{ items: ActionItem[] }>(`${BASE}/by-record?type=${type}&id=${encodeURIComponent(id)}`),
  counts: (type: ActionLinkType) => api.get<{ counts: Record<string, number> }>(`${BASE}/counts?type=${type}`),
  targets: (type: ActionLinkType, q: string) =>
    api.get<{ items: ActionLinkTarget[] }>(`${BASE}/link-targets?type=${type}&q=${encodeURIComponent(q)}`),
  detail: (id: string) => api.get<{ item: ActionItem; events: ActionEvent[] }>(`${BASE}/${encodeURIComponent(id)}`),
  create: (d: ActionDraft & { status?: ActionStatus }) => api.post<{ item: ActionItem }>(BASE, d),
  update: (id: string, d: Partial<ActionDraft>) => api.patch<{ item: ActionItem }>(`${BASE}/${encodeURIComponent(id)}`, d),
  move: (id: string, status: ActionStatus, beforeId: string | null) =>
    api.post<{ ok: true; order: ActionColumnOrder }>(`${BASE}/${encodeURIComponent(id)}/move`, { status, beforeId }),
  note: (id: string, note: string) => api.post<{ ok: true }>(`${BASE}/${encodeURIComponent(id)}/notes`, { note }),
  remove: (id: string) => api.delete<{ ok: true }>(`${BASE}/${encodeURIComponent(id)}`),
};

// ─── Vocabulary ───────────────────────────────────────────────────────────────

export const STATUS_KEY: Record<ActionStatus, string> = {
  todo: 'actStatus_todo', in_progress: 'actStatus_in_progress', blocked: 'actStatus_blocked', done: 'actStatus_done',
};
export const PRIORITY_KEY: Record<ActionPriority, string> = {
  low: 'actPriority_low', normal: 'actPriority_normal', high: 'actPriority_high',
};
export const LINK_TYPE_KEY: Record<ActionLinkType, string> = {
  po: 'actLink_po', so: 'actLink_so', as: 'actLink_as', client: 'actLink_client', ws: 'actLink_ws', lot: 'actLink_lot',
};

/** What opens the page of each kind of record a card can point at. */
export const LINK_ACCESS: Record<ActionLinkType, AccessKey> = {
  po: 'orders.view', so: 'sellorders.view', as: 'aftersales.view',
  client: 'clients.view', ws: 'leads_website.view', lot: 'inventory.view',
};

/** The record's page, for a link the viewer can open. */
export function linkPath(link: Pick<ActionLink, 'type' | 'id'>): string | null {
  if (!link.id) return null;
  const id = encodeURIComponent(link.id);
  switch (link.type) {
    case 'po': return `/purchase-orders/${id}`;
    case 'so': return `/sell-orders/${id}`;
    case 'as': return `/after-sales/${id}`;
    case 'client': return `/clients/${id}`;
    case 'ws': return `/leads/website/${id}`;
    case 'lot': return `/inventory/${id}`;
  }
}

// ─── Board state ──────────────────────────────────────────────────────────────

export type Columns = Record<ActionStatus, ActionItem[]>;

/** The board's four columns, each top to bottom. */
export function toColumns(items: readonly ActionItem[]): Columns {
  const cols = Object.fromEntries(ACTION_STATUSES.map(s => [s, [] as ActionItem[]])) as Columns;
  for (const i of items) cols[i.status].push(i);
  for (const s of ACTION_STATUSES) cols[s].sort((a, b) => a.position - b.position);
  return cols;
}

const flat = (cols: Columns): ActionItem[] => ACTION_STATUSES.flatMap(s => cols[s]);

/**
 * The board as it looks right after a drop, before the server answers: the
 * card leaves its column and lands above `beforeId` in `to` (the bottom when
 * null or not there). Positions are rewritten 0..n-1 in each column touched.
 */
export function moveCard(items: readonly ActionItem[], id: string, to: ActionStatus, beforeId: string | null): ActionItem[] {
  const card = items.find(i => i.id === id);
  if (!card) return [...items];
  const cols = toColumns(items.filter(i => i.id !== id));
  const target = cols[to];
  const at = beforeId === null ? -1 : target.findIndex(i => i.id === beforeId);
  const moved: ActionItem = {
    ...card, status: to,
    completedAt: to !== 'done' ? null : card.status === 'done' ? card.completedAt : new Date().toISOString(),
  };
  if (at < 0) target.push(moved); else target.splice(at, 0, moved);
  for (const s of new Set<ActionStatus>([card.status, to])) {
    cols[s] = cols[s].map((i, n) => (i.position === n ? i : { ...i, position: n }));
  }
  return flat(cols);
}

/** Applies the order the server answered a move with. Cards it names keep their data. */
export function applyOrder(items: readonly ActionItem[], order: ActionColumnOrder): ActionItem[] {
  const placed = new Map<string, { status: ActionStatus; position: number }>();
  for (const s of ACTION_STATUSES) order[s]?.forEach((id, n) => placed.set(id, { status: s, position: n }));
  return items.map(i => {
    const p = placed.get(i.id);
    return p && (p.status !== i.status || p.position !== i.position) ? { ...i, ...p } : i;
  });
}

/** Whether a card belongs on a board filtered by assignee: `all`, `me`,
 *  `none` (unassigned) or a member's id. */
export function matchesAssignee(item: Pick<ActionItem, 'assignee'>, filter: string, meId: string | null): boolean {
  if (filter === 'all') return true;
  if (filter === 'none') return item.assignee === null;
  const want = filter === 'me' ? meId : filter;
  return want !== null && item.assignee?.id === want;
}

/** The board after a card was created or edited here: replaced in place or
 *  put on top, and left out when it no longer matches the board's filter. */
export function upsertCard(items: readonly ActionItem[], next: ActionItem, filter: string, meId: string | null): ActionItem[] {
  if (!matchesAssignee(next, filter, meId)) return items.filter(i => i.id !== next.id);
  return items.some(i => i.id === next.id) ? items.map(i => (i.id === next.id ? next : i)) : [next, ...items];
}

/** Puts one card back where it was before a move the server refused. Every
 *  other card keeps what it has now, so a move that landed meanwhile stands;
 *  the refetch that follows settles the positions. */
export function undoMove(items: readonly ActionItem[], was: ActionItem): ActionItem[] {
  return items.map(i => (i.id === was.id
    ? { ...i, status: was.status, position: was.position, completedAt: was.completedAt }
    : i));
}

/** What a move does to the board around the request. */
export type MoveHooks = {
  /** Draws the move before the server answers. */
  optimistic: () => void;
  /** Applies the order the server answered with. */
  landed: (order: ActionColumnOrder) => void;
  /** Puts the card back after a refusal. */
  revert: () => void;
  /** Rereads the board. */
  reload: () => void;
  /** Tells the user the move failed. */
  failed: (err: unknown) => void;
};

/**
 * Sends a move to the server. A card on the board moves at once and goes back
 * if refused. A card the board doesn't hold (reopened from the Archive, opened
 * by link outside the assignee filter, just reassigned out of it) has nothing
 * to draw or undo, but the move still goes out, and the board rereads when the
 * card now belongs on it. Resolves to whether the server took the move.
 */
export async function sendMove(
  id: string, to: ActionStatus, beforeId: string | null,
  where: { onBoard: boolean; belongs: boolean }, hooks: MoveHooks,
): Promise<boolean> {
  if (where.onBoard) hooks.optimistic();
  try {
    const r = await actionsApi.move(id, to, beforeId);
    if (where.onBoard) hooks.landed(r.order);
    else if (where.belongs) hooks.reload();
    actionsChanged();
    return true;
  } catch (err) {
    hooks.failed(err);
    if (where.onBoard) {
      hooks.revert();
      // The server knows which other moves landed.
      hooks.reload();
    }
    return false;
  }
}

/** The Archive's rows after a card opened from it changed: a card moved out
 *  of Done leaves, one still done is redrawn in place. Pages already loaded
 *  stay, and the cursor still points past them. */
export function archiveAfterChange(items: readonly ActionItem[], next: ActionItem): ActionItem[] {
  if (next.status !== 'done') return items.filter(i => i.id !== next.id);
  return items.map(i => (i.id === next.id ? next : i));
}

/** Where a drop lands in a column: above the first card whose middle is below `y`. */
export function slotFromRects(cards: readonly { id: string; top: number; bottom: number }[], y: number): string | null {
  for (const c of cards) if (y < (c.top + c.bottom) / 2) return c.id;
  return null;
}

/**
 * Whether a poll answer may replace the board. A read that started before the
 * last local change, or lands mid-drag, would put back what the user just did.
 * One started in the same millisecond is the reread that change asked for.
 */
export function pollIsFresh(startedAt: number, lastChangeAt: number, dragging: boolean): boolean {
  return !dragging && startedAt >= lastChangeAt;
}

// ─── My open cards (sidebar count, Home) ──────────────────────────────────────

export const ACTIONS_CHANGED = 'act-actions-changed';
let mineCount = 0;
let reading = false;
let stale = false;
const readers = new Set<() => void>();

export function refreshActionsCount() {
  if (reading) { stale = true; return; }
  reading = true;
  actionsApi.mine(1)
    // A count that fails to load stays as it was; it is never worth a dialog.
    .then(r => { mineCount = r.count; for (const l of readers) l(); }, () => {})
    .finally(() => {
      reading = false;
      if (stale) { stale = false; refreshActionsCount(); }
    });
}

const onVisible = () => { if (document.visibilityState === 'visible') refreshActionsCount(); };

function watchCount(onChange: () => void) {
  if (readers.size === 0) {
    window.addEventListener(ACTIONS_CHANGED, refreshActionsCount);
    document.addEventListener('visibilitychange', onVisible);
  }
  readers.add(onChange);
  if (!reading) refreshActionsCount();
  return () => {
    readers.delete(onChange);
    if (readers.size === 0) {
      window.removeEventListener(ACTIONS_CHANGED, refreshActionsCount);
      document.removeEventListener('visibilitychange', onVisible);
    }
  };
}

const watchNothing = () => () => {};

export function useMyActionsCount(enabled: boolean): number {
  const n = useSyncExternalStore(enabled ? watchCount : watchNothing, () => mineCount);
  return enabled ? n : 0;
}

export const actionsChanged = () => window.dispatchEvent(new Event(ACTIONS_CHANGED));
