// Whether a Market part number is worth asking eBay about, and what to ask.
//
// The part_number column is free text, and plenty of it is not a part number:
// a synthesised MIXED_512GB_SATA, a placeholder (n/a, None, UNKNOWN), a
// purchaser's note ("6521AA5514L... (型号待核实)", R740_XD_BROKEN), a row number
// typed into the wrong cell, or a die-revision code (AFR, BB1) on its own. An
// eBay search for any of those matches unrelated listings, and the price it
// brings back is worse than none.

import { canonicalPartNumber, stripPartPrefix } from './partNumberCanon.js';

export type EbayPartSkip = 'empty' | 'note';

export type EbayPartQuery =
  | { ok: true; queries: string[] }
  | { ok: false; reason: EbayPartSkip };

const PLACEHOLDERS = new Set([
  'NA', 'N/A', 'NONE', 'NULL', 'NIL', 'UNKNOWN', 'OTHER', 'OTHERS', 'MIXED',
  'MISC', 'VARIOUS', 'TBD', 'TBC', 'NC', 'NO', 'NOPN', 'NOPARTNUMBER', '?',
]);

/**
 * Whether a part number is a stand-in for one (n/a, None, MIXED, No-PN), as
 * written or once canonicalised. Inventory grouping uses it too: lots sharing
 * a placeholder share nothing else, so they must not fold into one product.
 */
export function isPlaceholderPartNumber(raw: string | null | undefined): boolean {
  const pn = (raw ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
  return PLACEHOLDERS.has(pn) || PLACEHOLDERS.has(canonicalPartNumber(pn));
}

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
  if (isPlaceholderPartNumber(pn)) return { ok: false, reason: 'note' };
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

// What canonicalPartNumber drops between characters.
const SEP_CLASS = '[ \\t\\n\\v\\f\\r_-]';
const SEP = `${SEP_CLASS}*`;
// A model number: a short family word (i7, E5, W, Gold, RTX, EPYC) and then a
// run of digits. An HP spare (850880-001) or a vendor part number that ends in
// digits (MZ7LM960HCHP-00003, L62758-601) has a number or a long code there.
const MODEL_NUMBER = /(?:^|[\s_-])[a-z]{1,6}\d?[\s_-]+\d+$/i;
// A word after a model number that makes it another model: E5-2680 v4,
// RTX 3090 Ti, RTX 4070 Super, RX 6800 XT.
const REVISION_AFTER = new RegExp(`^${SEP_CLASS}+(?:v\\d+|ti|super|xtx?)(?![a-z0-9])`, 'i');

// A whole machine whose title names the CPU or card: a vendor's system line,
// an installed OS, or both a memory and a storage size.
const MACHINE_TITLE = new RegExp([
  '\\b(?:optiplex|poweredge|proliant|thinkcentre|thinkstation|thinkpad|thinksystem|elitedesk|prodesk',
  '|elitebook|probook|precision|latitude|inspiron|vostro|primergy|chromebook|macbook|imac|nuc',
  '|all[\\s-]?in[\\s-]?one|(?:mini|gaming|tower|desktop)\\s*pc|laptop|notebook)\\b',
  '|\\bwin(?:dows)?\\s*1[01]\\b',
  '|\\b\\d+(?:\\.\\d+)?\\s*gb\\b(?!\\/s).*\\b\\d+(?:\\.\\d+)?\\s*(?:gb|tb)\\b(?!\\/s)',
].join(''), 'i');

/**
 * Whether an eBay listing title names this part. Folding both the same way
 * lets "HMA81GU6CJR8N-XN" match a title that writes "HMA81GU6CJR8NXN" or
 * "hma81gu6cjr8n xn".
 *
 * A vendor part number matches anywhere in the title, since listings often
 * add a revision suffix to the same part (M393A2K40BB1-CRC0Q). A model number
 * ending in digits (i7-9700, Gold 6130, E5-2680, RTX 3090) is another product
 * once a letter or digit follows it (9700K, 6130T) or a revision word does
 * (v4, Ti), so the title has to name it as a whole word. It is also not a
 * price for the part when the title is a whole machine built around it.
 */
export function ebayTitleMatches(title: string, query: string): boolean {
  const q = canonicalPartNumber(query);
  if (q.length === 0 || !canonicalPartNumber(title).includes(q)) return false;
  if (!MODEL_NUMBER.test(stripPartPrefix(query).trim())) return true;
  if (MACHINE_TITLE.test(title)) return false;
  const body = [...q].map((ch) => ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join(SEP);
  const re = new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`, 'gi');
  for (const m of title.matchAll(re)) {
    if (!REVISION_AFTER.test(title.slice(m.index + m[0].length))) return true;
  }
  return false;
}

// Several units priced together: "Lot of 4", "4x Samsung 16GB", "16GB x4",
// "(4x16GB)", "(4)", "(x4)", "DDR4 x 2 RDIMM", "2x Xeon Gold 6130". A count is one or two digits, and an
// "x N" count follows a size or ends the title; the x in a part or model
// (X710, 5950X, Exos X18), a PCIe width (PCIe 3.0 x16) and a port count
// (2x 25GbE, 2x SFP+) are not counts.
const MULTI_UNIT = new RegExp([
  '\\b(?:lot|lots|pcs|pieces|bulk|kit)\\b',
  '|\\b(?:[2-9]|\\d{2,})\\s*x\\s*\\d+(?:\\.\\d+)?\\s*(?:gb|tb)\\b',
  '|\\(\\s*x?\\s*(?:[2-9]|\\d{2,})\\s*\\)',
  '|(?:^|\\s)(?:[2-9]|\\d{2})\\s*x\\s+(?!\\d*(?:\\.\\d+)?\\s*(?:gbe|gb\\/s|gbps|g\\b|sfp|qsfp|port|rj45))',
  '|\\b\\d+(?:\\.\\d+)?\\s*(?:gb|tb)\\s+x\\s*(?:[2-9]|\\d{2})(?![a-z0-9.])',
  '|(?<!\\b(?:pci|pcie|pci[\\s-]?e|express|gen\\s*\\d|\\d\\.\\d|nvme|lanes?|slot|hba))\\s+x\\s*[2-9](?![a-z0-9.])',
].join(''), 'i');

/** Whether an eBay listing title prices several units together. */
export function ebayTitleIsMultiUnit(title: string): boolean {
  return MULTI_UNIT.test(title);
}
