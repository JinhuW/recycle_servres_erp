import { canonicalPartNumber, parseSerials } from '@recycle-erp/shared';
import { ApiError } from './api';
import type { Translate } from './orderPresentation';
import type { TakeoverAnswer } from './poPermissions';

// Box check: a manager counting a PO's lines against the box that arrived.
// Pure — the page owns the state, this decides what it means. (One exception,
// the entry's takeover answer, which has to outlive the page.)

export const BOX_CHECK_REASONS = ['missing', 'short', 'wrong_part', 'damaged', 'not_as_described'] as const;
export type BoxCheckReason = typeof BOX_CHECK_REASONS[number];

// Flags were retired for editing the line itself; the server still stores
// them, and every write from the page clears one left over from before.
export type LineCheck = {
  lineId: string;
  counted: number;
  flagReason?: BoxCheckReason | null;
  flagNote?: string | null;
  checkedAt: string | null;
};
export type CheckExtra = {
  id: string; partNumber: string; note: string | null; createdAt: string; sentAt?: string | null;
};
export type ChecksResponse = { lines: LineCheck[]; extras: CheckExtra[] };

// `qty` is what was bought; `stockQty`, what is left of it after any sale, is
// what the box can hold. An older backend sends no stockQty, and its qty was
// the stock.
export type CheckableLine = {
  id: string; qty: number; stockQty?: number; partNumber: string | null; serialNumber: string | null;
};

export function shelfQty(line: { qty: number; stockQty?: number }): number {
  return line.stockQty ?? line.qty;
}

// The bought qty that leaves `counted` on the shelf: the units sold stay sold.
export function boughtForCount(line: { qty: number; stockQty?: number }, counted: number): number {
  return counted + line.qty - shelfQty(line);
}

// `absent`: lowered to 0 — nothing of it arrived — and not yet ticked.
export type LineCheckState = 'open' | 'partial' | 'absent' | 'done';

// Approve needs the PO at Reviewing, so opening review mode before then offers
// to move it there. Later stages open as a recount — moving one back would
// reopen its closed book — and an archived PO can't move at all.
export function asksToMoveToReviewing(o: { lifecycle: string; archived: boolean }): boolean {
  return !o.archived && (o.lifecycle === 'draft' || o.lifecycle === 'in_transit');
}

// The takeover answer given on the way into review mode, held for that
// visit's Approve: one review, one question. A module value because the page
// remounts on every line save in its drawer. Set or cleared by every entry,
// and it only stands while the manager is still the one it answered about.
let entryAnswer: { orderId: string; answer: TakeoverAnswer } | null = null;

export function stashEntryAnswer(orderId: string, answer: TakeoverAnswer | null): void {
  entryAnswer = answer ? { orderId, answer } : null;
}

export function entryAnswerFor(
  o: { id: string; manager?: { id: string } | null },
): TakeoverAnswer | null {
  if (entryAnswer?.orderId !== o.id) return null;
  return entryAnswer.answer.fromManagerId === (o.manager?.id ?? null) ? entryAnswer.answer : null;
}

// Review mode's moves name the stage they saw (`fromStage`); the server refuses
// one the PO has since left with where it really is. Every other refusal is
// the server's to word.
export function readStageMoved(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const body = err.body as { code?: unknown; lifecycle?: unknown } | null | undefined;
  return body?.code === 'stageMoved' && typeof body.lifecycle === 'string' ? body.lifecycle : null;
}

// Most lines arrive complete, so an untouched line reads as its full stock; the
// manager only lowers it when something is short. Checked is its own answer
// (checkedAt), never inferred from the count.
export function emptyCheck(lineId: string, qty: number): LineCheck {
  return { lineId, counted: qty, checkedAt: null };
}

export function countOf(line: CheckableLine, check: LineCheck | undefined): number {
  return Math.min(check?.counted ?? shelfQty(line), shelfQty(line));
}

// A tick confirms the count as it stands, short or not: a short box is
// settled by lowering the count, or by editing the line to what arrived.
export function lineState(line: CheckableLine, check: LineCheck | undefined): LineCheckState {
  if (check?.checkedAt) return 'done';
  const n = countOf(line, check);
  if (n === 0) return 'absent';
  return n < shelfQty(line) ? 'partial' : 'open';
}

// Checked, but for fewer units than the line carries — at least one arrived.
export function isShortChecked(line: CheckableLine, check: LineCheck | undefined): boolean {
  const n = countOf(line, check);
  return !!check?.checkedAt && n > 0 && n < shelfQty(line);
}

// Checked at 0: the line isn't in the box, and Approve sets its qty to 0.
export function isAbsentChecked(line: CheckableLine, check: LineCheck | undefined): boolean {
  return !!check?.checkedAt && countOf(line, check) === 0;
}

export type OrderedLines<L> = { open: L[]; done: L[] };

// Open lines keep the PO's order so the list still reads against the
// paperwork; checked lines sink, newest first, so the one just ticked lands
// right under the divider where the eye follows it.
export function orderLines<L extends CheckableLine>(
  lines: readonly L[], checks: ReadonlyMap<string, LineCheck>,
): OrderedLines<L> {
  const out: OrderedLines<L> = { open: [], done: [] };
  for (const l of lines) {
    const s = lineState(l, checks.get(l.id));
    if (s === 'done') out.done.push(l);
    else out.open.push(l);
  }
  const at = (l: L) => checks.get(l.id)?.checkedAt ?? '';
  out.done.sort((a, b) => (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : 0));
  return out;
}

export type Tally = {
  units: number; counted: number;
  open: number; partial: number; absent: number; done: number;
};

// `counted` is the units on checked lines: with the count starting full, only
// a tick says anyone looked.
export function tally(lines: readonly CheckableLine[], checks: ReadonlyMap<string, LineCheck>): Tally {
  const t: Tally = { units: 0, counted: 0, open: 0, partial: 0, absent: 0, done: 0 };
  for (const l of lines) {
    const c = checks.get(l.id);
    const s = lineState(l, c);
    t.units += shelfQty(l);
    if (s === 'done') t.counted += countOf(l, c);
    t[s] += 1;
  }
  return t;
}

// How far the box check got: products ticked against the products on the PO.
// Review mode's Approve waits for all of them; the PO page's own move to
// Ready to Pay asks before going on with fewer.
export function checkProgress(
  lines: readonly { id: string }[], checks: readonly LineCheck[],
): { checked: number; total: number } {
  const ticked = new Set(checks.filter(c => c.checkedAt).map(c => c.lineId));
  return { checked: lines.filter(l => ticked.has(l.id)).length, total: lines.length };
}

// What the PO's box label counts once the review is done: the products with
// a unit counted, by # (a transfer's two rows of one product are one), and
// those units. A line counted 0 arrived empty.
export function reviewedCounts<L extends CheckableLine & { no?: number }>(
  lines: readonly L[], checks: ReadonlyMap<string, LineCheck>,
): { products: number; units: number } {
  const products = new Set<number | string>();
  let units = 0;
  for (const l of lines) {
    const n = countOf(l, checks.get(l.id));
    if (n === 0) continue;
    products.add(l.no ?? l.id);
    units += n;
  }
  return { products: products.size, units };
}

export type ScanMatch<L> = { line: L } | { ambiguous: string[] };

// Which same-part line a scan lands on: one still waiting first, so a short
// line can't swallow every scan of its part number.
const SCAN_RANK: Record<LineCheckState, number> = { open: 0, partial: 1, absent: 2, done: 3 };

export function spellsSerial(line: CheckableLine, q: string): boolean {
  return parseSerials(line.serialNumber).some(s => canonicalPartNumber(s) === q);
}

// Every line Enter could land on: a part number holding the text anywhere, one
// a label extends with its suffix, or a serial the text spells.
function scanFits(line: CheckableLine, q: string): boolean {
  const pn = canonicalPartNumber(line.partNumber);
  return (pn !== '' && (pn.includes(q) || (q.length >= 6 && pn.length >= 6 && q.startsWith(pn))))
    || spellsSerial(line, q);
}

// What the list narrows to while text sits in the scan box; null is no filter.
// Empty is judged after canonicalising, so a lone separator filters nothing.
export function filterScan<L extends CheckableLine>(lines: readonly L[], raw: string): L[] | null {
  const q = canonicalPartNumber(raw);
  return q ? lines.filter(l => scanFits(l, q)) : null;
}

// A scanner types the label and presses Enter. Exact part number first, then
// a prefix (labels often carry a suffix the PO line doesn't), then a serial,
// and last any part number holding the text — what a person types off a
// label. A prefix or fragment that fits lines with different part numbers is
// a different SKU each — a speed grade, a revision — so it is handed back,
// not guessed.
export function matchScan<L extends CheckableLine>(
  lines: readonly L[], checks: ReadonlyMap<string, LineCheck>, raw: string,
): ScanMatch<L> | null {
  const q = canonicalPartNumber(raw);
  if (!q) return null;
  const pick = (hits: L[]): ScanMatch<L> | null => {
    const rank = (l: L) => SCAN_RANK[lineState(l, checks.get(l.id))];
    const best = hits.reduce<L | null>((b, l) => (b === null || rank(l) < rank(b) ? l : b), null);
    return best ? { line: best } : null;
  };
  const exact = lines.filter(l => canonicalPartNumber(l.partNumber) === q);
  if (exact.length) return pick(exact);
  if (q.length >= 6) {
    let prefix = lines.filter(l => {
      const pn = canonicalPartNumber(l.partNumber);
      return pn.length >= 6 && (q.startsWith(pn) || pn.startsWith(q));
    });
    // A label with a suffix names the most specific line it extends.
    const longest = Math.max(0, ...prefix
      .map(l => canonicalPartNumber(l.partNumber))
      .filter(pn => q.startsWith(pn))
      .map(pn => pn.length));
    if (longest) prefix = prefix.filter(l => canonicalPartNumber(l.partNumber).length === longest);
    const pns = new Map(prefix.map(l => [canonicalPartNumber(l.partNumber), l.partNumber ?? '']));
    if (pns.size > 1) return { ambiguous: [...pns.values()] };
    if (prefix.length) return pick(prefix);
  }
  const serial = lines.filter(l => spellsSerial(l, q));
  if (serial.length) return pick(serial);
  const part = lines.filter(l => canonicalPartNumber(l.partNumber).includes(q));
  const pns = new Map(part.map(l => [canonicalPartNumber(l.partNumber), l.partNumber ?? '']));
  if (pns.size > 1) return { ambiguous: [...pns.values()] };
  return pick(part);
}

// The part numbers an ambiguous scan fits, for its message. A short fragment
// can fit dozens; the filtered list beside the message names the rest.
export function partsNamed(pns: readonly string[], t: Translate, max = 5): string {
  const named = pns.slice(0, max).join(', ');
  return pns.length > max ? `${named} ${t('acAndMore', { n: pns.length - max })}` : named;
}

// After a line is checked the selection moves on to the next line
// still open below it (wrapping), so the keyboard flow continues.
export function nextOpenAfter<L extends CheckableLine>(
  lines: readonly L[], checks: ReadonlyMap<string, LineCheck>, fromId: string,
): L | null {
  const open = orderLines(lines, checks).open;
  if (!open.length) return null;
  const idx = lines.findIndex(l => l.id === fromId);
  return open.find(l => lines.indexOf(l) > idx) ?? open[0] ?? null;
}

// One body for every write, so a debounced save and a pre-approve flush can't
// disagree about whether the line is checked.  The count is clamped to the
// line's current stock: a qty lowered on the PO page after the count would
// otherwise make every later write of this line a 400.
export function checkBody(c: LineCheck, qty: number) {
  return {
    counted: Math.min(c.counted, qty), checked: c.checkedAt !== null,
    flagReason: null, flagNote: null,
  };
}

export function boxCheckReasonKey(r: BoxCheckReason | string): string {
  switch (r) {
    case 'missing': return 'bcReasonMissing';
    case 'short': return 'bcReasonShort';
    case 'wrong_part': return 'bcReasonWrongPart';
    case 'damaged': return 'bcReasonDamaged';
    default: return 'bcReasonNotAsDescribed';
  }
}

type FlagDetail = { partNumber?: string | null; reason?: string; note?: string | null };
type ExtraDetail = { partNumber?: string; note?: string | null };

// A `box_check_flagged` event, read the same way on the PO page's log and the
// Activity page.
export function boxCheckEventLines(d: Record<string, unknown>, t: Translate): { count: number; lines: string[] } {
  const flags = Array.isArray(d.flags) ? d.flags as FlagDetail[] : [];
  const extras = Array.isArray(d.extras) ? d.extras as ExtraDetail[] : [];
  return {
    count: flags.length + extras.length,
    lines: [
      ...flags.map(f => `${f.partNumber ?? '—'}: ${t(boxCheckReasonKey(f.reason ?? ''))}`
        + (f.note ? ` (${f.note})` : '')),
      ...extras.map(x => t('bcExtraItem', { pn: x.partNumber ?? '' }) + (x.note ? ` (${x.note})` : '')),
    ],
  };
}
