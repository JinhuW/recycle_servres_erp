// Draws a page the way it stands once its reads have answered, without a DOM:
// React's server renderer, with the hooks that only work in a browser kept
// between passes. Each pass draws, runs the effects whose inputs changed, and
// lets their promises and short timers land; it stops when nothing moves.
//
//   vi.mock('react', async (real) => settledReact(await real()));

import type * as ReactModule from 'react';
import { vi } from 'vitest';

type Slot = { value?: unknown; deps?: readonly unknown[]; cleanup?: (() => void) | void; pass: number };
type Effect = { slot: Slot; run: () => void | (() => void); deps?: readonly unknown[] };

const slots = new Map<string, Slot>();
let effects: Effect[] = [];
let dirty = false;
let pass = 0;

const same = (a?: readonly unknown[], b?: readonly unknown[]) =>
  !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

// Two components can stand at one place in the tree in turn (a list, then the
// record opened from it), so a hook is known by who called it as well.
const caller = () => new Error().stack?.split('\n')[4]?.trim().split(' ')[1] ?? '';

export function settledReact(real: typeof ReactModule): typeof ReactModule {
  const slot = (make: () => unknown): Slot => {
    const key = `${real.useId()} ${caller()}`;
    let s = slots.get(key);
    if (!s) slots.set(key, s = { value: make(), pass });
    s.pass = pass;
    return s;
  };
  const memo = (make: () => unknown, deps?: readonly unknown[]) => {
    const s = slot(() => undefined);
    if (!same(s.deps, deps)) { s.value = make(); s.deps = deps; }
    return s.value;
  };
  const effect = (run: Effect['run'], deps?: readonly unknown[]) => {
    const s = slot(() => undefined);
    if (!same(s.deps, deps)) effects.push({ slot: s, run, deps });
  };
  const state = (init: unknown) => {
    const s = slot(() => {
      const box = { value: typeof init === 'function' ? init() : init };
      return [box, (next: unknown) => {
        const to = typeof next === 'function' ? next(box.value) : next;
        if (Object.is(to, box.value)) return;
        box.value = to;
        dirty = true;
      }];
    });
    const [box, set] = s.value as [{ value: unknown }, unknown];
    return [box.value, set];
  };
  const hooks = {
    useState: (init: unknown) => state(init),
    useRef: (init: unknown) => slot(() => ({ current: init })).value,
    useMemo: (make: () => unknown, deps: readonly unknown[]) => memo(make, deps),
    useCallback: (fn: unknown, deps: readonly unknown[]) => memo(() => fn, deps),
    useEffect: (run: Effect['run'], deps?: readonly unknown[]) => effect(run, deps),
    useLayoutEffect: (run: Effect['run'], deps?: readonly unknown[]) => effect(run, deps),
    useSyncExternalStore: (subscribe: (changed: () => void) => () => void, get: () => unknown) => {
      effect(() => subscribe(() => { dirty = true; }), [subscribe]);
      return get();
    },
  } as unknown as Partial<typeof ReactModule>;
  return { ...real, ...hooks, default: { ...real, ...hooks } } as typeof ReactModule;
}

/** The markup once nothing moves any more. `draw` renders the whole tree. */
export async function settle(draw: () => string): Promise<string> {
  slots.clear();
  vi.useFakeTimers({ now: new Date('2026-12-17T12:00:00Z') });
  try {
    let still = 0;
    for (let i = 0; i < 40; i++) {
      pass++;
      effects = [];
      dirty = false;
      const html = draw();
      for (const [key, s] of slots) {
        if (s.pass === pass) continue;
        s.cleanup?.();
        slots.delete(key);
      }
      const ran = effects;
      for (const e of ran) {
        e.slot.cleanup?.();
        e.slot.deps = e.deps;
        e.slot.cleanup = e.run() ?? undefined;
      }
      await vi.advanceTimersByTimeAsync(400);
      // An effect without inputs runs every pass, and one whose inputs are
      // made anew each render (a context's function) does too: only what
      // they change counts, over two quiet passes.
      still = dirty ? 0 : still + 1;
      if (!dirty && (ran.every(e => !e.deps) || still > 1)) return html;
    }
    throw new Error('the page never came to rest');
  } finally {
    for (const s of slots.values()) s.cleanup?.();
    vi.useRealTimers();
  }
}

export type Sent = { method: string; path: string };
/** What the API answers, by the start of the path; the longest match wins. */
export type Answers = Record<string, unknown>;

/**
 * Puts `answers` behind the app's API client and lists what was asked of it.
 * A call nobody answers stays pending and is listed in `unanswered`.
 */
export function answerApi(api: object, answers: Answers): { sent: Sent[]; unanswered: string[] } {
  const log = { sent: [] as Sent[], unanswered: [] as string[] };
  const call = (method: string) => (path: string) => {
    // A key is a GET's path, or `POST <path>` for a read the API takes by POST.
    const asked = method === 'GET' ? path : `${method} ${path}`;
    const hit = Object.keys(answers).filter(k => asked.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    log.sent.push({ method: hit !== undefined && method === 'POST' ? 'POST (read)' : method, path });
    if (hit !== undefined) return Promise.resolve(structuredClone(answers[hit]));
    log.unanswered.push(`${method} ${path}`);
    return new Promise(() => undefined);
  };
  Object.assign(api, {
    get: call('GET'), getQuiet: call('GET'), post: call('POST'), put: call('PUT'), patch: call('PATCH'), delete: call('DELETE'),
  });
  return log;
}

/** Every control in the markup, by what it says: its text, or else its name. */
export function controls(html: string): string[] {
  const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
  const out: string[] = [];
  for (const m of html.matchAll(/<(button|input|select|textarea)\b([^>]*)>/g)) {
    const [tag, kind] = [m[0], m[1]!];
    const end = html.indexOf(`</${kind}>`, m.index);
    const text = kind === 'button' && end > 0
      ? html.slice(m.index! + tag.length, end).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : '';
    out.push(`${kind}: ${text || attr(tag, 'aria-label') || attr(tag, 'title') || attr(tag, 'placeholder') || attr(tag, 'type')}`);
  }
  return out;
}
