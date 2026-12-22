// Allowlist + validators for per-user UI preferences.
// Adding a new preference is one entry here — no schema migration.
//
// The wire format is a flat, string-keyed map. Each key has a validator that
// accepts the parsed JSON value and returns `true` if it is acceptable. A
// `null` value always means "unset this key" and bypasses the validator.

type Validator = (v: unknown) => boolean;

const isOneOf = <T extends string>(...allowed: T[]): Validator =>
  (v) => typeof v === 'string' && (allowed as readonly string[]).includes(v);

// Column and section ids: a few dozen short names at most. The row is read on
// every request, so an unbounded list would be a cost every call pays.
const isStringArray: Validator = (v) =>
  Array.isArray(v) && v.length <= 100 && v.every((x) => typeof x === 'string' && x.length <= 64);

const isBoolean: Validator = (v) => typeof v === 'boolean';

// Category ids live in a DB lookup table, so this one can't be pinned to a
// literal union like the keys above — bound the length instead.
const isShortString: Validator = (v) =>
  typeof v === 'string' && v.length > 0 && v.length <= 64;

const isPercent: Validator = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 100;

// Keys map to validators. Unknown keys are rejected.
const SCHEMA: Record<string, Validator> = {
  'language':                 isOneOf('en', 'zh'),
  'tweaks.density':           isOneOf('comfortable', 'compact'),
  // A role id. Not checked against the roles: one deleted later reads as no
  // preview, so one that never existed may too.
  'tweaks.previewRole':       isShortString,
  'inventory.cols.manager':   isStringArray,
  'inventory.cols.purchaser': isStringArray,
  'analysis.collapsed':       isStringArray,
  'orders.cols':              isStringArray,
  'market.showStaleOnly':     isBoolean,
  'market.howToHidden':       isBoolean,
  'submit.lastCategory':      isShortString,
  'scan.deskCamera':          isBoolean,
  // A camera's device label (e.g. "Jinhu's iPhone Camera"); deviceIds are
  // re-issued per session, labels aren't.
  'scan.cameraLabel':         isShortString,
  'sellOrders.lineGroup':     isOneOf('warehouse', 'po', 'none'),
  'sellOrders.marketPercent': isPercent,
  'pack.labelAuto':           isBoolean,
  'review.labelAuto':         isBoolean,
  'pack.labelSize':           isOneOf('50x25mm', '4x6', '4x3', '2.25x1.25'),
  'pack.labelLanguage':       isOneOf('auto', 'tspl', 'zpl', 'escpos'),
  'sidebar.folded':           isBoolean,
  'fleetWatch.accountHidden': isBoolean,
  'fleet.rackFolded':         isBoolean,
  'leads.view':               isOneOf('list', 'board'),
  'orders.view':              isOneOf('list', 'board'),
  'wechat.ddr':               isOneOf('DDR4', 'DDR5'),
  'actions.assignee':         isShortString,
  'onboarding.done':          isBoolean,
};

// Sent by a tab still open on an older bundle: taken without complaint, so the
// other keys in its batch still save, and never stored.
const IGNORED = new Set(['tweaks.rolePreview']);

export type PreferencePatchResult =
  | { ok: true; cleaned: Record<string, unknown> }
  | { ok: false; status: 400; error: string };

// Validates an incoming PATCH body. Returns the cleaned subset to merge
// (preserving the `null`-means-unset signal) or a 400 error describing the
// offending key.
export function validatePreferencePatch(body: unknown): PreferencePatchResult {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'body must be a JSON object' };
  }
  // Null-prototype on both sides: JSON.parse makes `__proto__` an own key,
  // and a plain-object lookup would hand `constructor` or `toString` back as a
  // "validator" and persist the key.
  const cleaned: Record<string, unknown> = Object.create(null);
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (IGNORED.has(key)) continue;
    const validator = Object.hasOwn(SCHEMA, key) ? SCHEMA[key] : undefined;
    if (!validator) {
      return { ok: false, status: 400, error: `unknown preference: ${key}` };
    }
    if (value === null) {
      cleaned[key] = null;
      continue;
    }
    if (!validator(value)) {
      return { ok: false, status: 400, error: `invalid value for ${key}` };
    }
    cleaned[key] = value;
  }
  return { ok: true, cleaned };
}
