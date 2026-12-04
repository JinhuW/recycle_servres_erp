// Whether a Market part number is worth asking eBay about, and what to ask.
//
// The part_number column is free text, and plenty of it is not a part number:
// a synthesised MIXED_512GB_SATA, a placeholder (n/a, None, UNKNOWN), a
// purchaser's note ("6521AA5514L... (型号待核实)", R740_XD_BROKEN), a row number
// typed into the wrong cell, or a die-revision code (AFR, BB1) on its own. An
// eBay search for any of those matches unrelated listings, and the price it
// brings back is worse than none.

import { canonicalPartNumber } from './partNumberCanon.js';

export type EbayPartSkip = 'empty' | 'note';

export type EbayPartQuery =
  | { ok: true; queries: string[] }
  | { ok: false; reason: EbayPartSkip };

const PLACEHOLDERS = new Set([
  'NA', 'N/A', 'NONE', 'NULL', 'NIL', 'UNKNOWN', 'OTHER', 'OTHERS', 'MIXED',
  'MISC', 'VARIOUS', 'TBD', 'TBC', 'NC', 'NO', 'NOPN', 'NOPARTNUMBER', '?',
]);

// A word anywhere in the value that marks it as a note about the part rather
// than the part itself.
const NOTE_WORDS = /\b(?:MIXED|BROKEN|DEFECT(?:IVE)?|TEST|SMOKETEST|DUP(?:LICATE)?|UNKNOWN|CHECK|VERIFY|TBD|NOTE|SAMPLE|LOT|BULK|ASSORTED)\b/i;

// CJK text, an ellipsis, brackets, '&' joining two parts, '×2' style counts:
// all written by a person describing, not copying, a label.
const NOTE_MARKS = /[　-鿿＀-￯]|\.\.\.|…|[()[\]{}&×]|\?/;

// A value that opens with a bus or device word is a spec ("SATA 240G"), not a
// part number.
const SPEC_LEAD = /^(?:SATA|NVME|SAS|SSD|HDD|RAM|DDR\d)\b/i;

// A real part number canonicalises to at least this many characters and
// carries at least one digit and one letter. 1–7 (row numbers) and AFR/BB1
// (die-revision codes) fall short.
const MIN_CANON = 5;
// Beyond this many words it is a description: "Nvidia Quadro RTX 5000 GPU".
const MAX_WORDS = 3;

/**
 * The search strings for a part number, most specific first, or why there are
 * none. A value with a trailing revision ("HMA81GU6CJR8N-XN N0 AD") also yields
 * its first word, since listings rarely carry the revision.
 */
export function ebayPartQuery(raw: string | null | undefined): EbayPartQuery {
  const pn = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!pn) return { ok: false, reason: 'empty' };
  if (PLACEHOLDERS.has(pn.toUpperCase())) return { ok: false, reason: 'note' };
  if (NOTE_MARKS.test(pn) || SPEC_LEAD.test(pn) || NOTE_WORDS.test(pn.replace(/_/g, ' '))) {
    return { ok: false, reason: 'note' };
  }
  const words = pn.split(' ');
  if (words.length > MAX_WORDS) return { ok: false, reason: 'note' };
  if (!looksLikePart(pn)) return { ok: false, reason: 'note' };

  const queries = [pn];
  if (words.length > 1 && looksLikePart(words[0]) && words[0].length >= 8) {
    queries.push(words[0]);
  }
  return { ok: true, queries };
}

// HP spares are all digits but always dashed: 936835-001, 420-00084-01. A bare
// run of digits (30402, 7515499) is more often a lot or row number.
const DASHED_DIGITS = /^\d+(?:-\d+)+$/;
const MIN_DASHED_DIGITS = 8;

function looksLikePart(s: string): boolean {
  const canon = canonicalPartNumber(s);
  if (canon.length < MIN_CANON || !/\d/.test(canon)) return false;
  return /[A-Z]/.test(canon) || (DASHED_DIGITS.test(s) && canon.length >= MIN_DASHED_DIGITS);
}

/**
 * Whether an eBay listing title names this part: the title's canonical form
 * contains the query's. Folding both the same way lets "HMA81GU6CJR8N-XN" match
 * a title that writes "HMA81GU6CJR8NXN" or "hma81gu6cjr8n xn".
 */
export function ebayTitleMatches(title: string, query: string): boolean {
  const q = canonicalPartNumber(query);
  return q.length > 0 && canonicalPartNumber(title).includes(q);
}
