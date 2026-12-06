// Actions (tasks), the activity feed, the home summary and fleet stats, read through the SPA's own GET routes (ops:read).
// See bridgeKit.ts for the helpers and docs/superpowers/plans/2026-12-05-mcp-full-coverage.md
// for which routes belong here.
//
// Fleet stats (routes/fleet.ts /health and /stats/*) read the ERP's own fleet_*
// tables and call no worker or coordinator. On an ERP running as a fleet
// mirror (FLEET_ROLE=mirror) the route itself forwards the read to the ERP the
// fleet runs on and falls back to its copy; that is the route's behaviour for
// the Fleet page too, so the tool is not marked external.

import { segment } from '../bridge';
import { type BridgedTool, PAGING_NOTE, S, str, tool } from './bridgeKit';

const LINK_TYPES = ['po', 'so', 'as', 'client', 'ws', 'lot'];
const LINK_TYPE_HELP = 'po = purchase order, so = sell order, as = after-sales case, client = supplier/client ' +
  '(uuid), ws = web submission, lot = inventory lot (uuid)';
const ACTIVITY_AREAS = ['po', 'so', 'inv', 'price', 'acct', 'ebay'];
const ACTIVITY_ACTIONS = [
  'created', 'status', 'edited', 'added', 'removed', 'priced', 'moved', 'archived', 'note', 'reviewed', 'queried',
];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ITEM_FIELDS =
  'Each card has id (TK-…), title, description, status (todo, in_progress, blocked, done), priority (low, normal, ' +
  'high), dueDate, assignee and createdBy ({ id, name }), link (the record it is about: type, id, label, status), ' +
  'noteCount, completedAt, createdAt and updatedAt.';

export const OPS_TOOLS: BridgedTool[] = [
  // ── Actions (the shared task board) ───────────────────────────────────────
  tool('ops:read', 'list_actions', 'List actions',
    `The Actions board (the team's shared task list): every open card plus Done cards completed in the last 14 days, ` +
    `as \`items\`, ordered by status column then position. ${ITEM_FIELDS} Older Done cards are in ` +
    `list_archived_actions. Pass countsFor to also get \`openCountsByRecord\`: open cards per record of that type ` +
    `({ recordId: count }).`,
    {
      assignee: S('"me", "none" (unassigned), or a user id'),
      q: S('search card id, title and linked record label'),
      countsFor: S(`also count open cards per record of this type: ${LINK_TYPE_HELP}`, { enum: LINK_TYPES }),
    },
    async (r, a) => {
      const board = await r.get('/api/actions', { assignee: str(a, 'assignee'), q: str(a, 'q') });
      const type = str(a, 'countsFor');
      if (!type) return board;
      const { counts } = await r.get('/api/actions/counts', { type });
      return { ...board, openCountsByRecord: counts };
    }),

  tool('ops:read', 'list_archived_actions', 'List archived actions',
    `Done action cards completed more than 14 days ago (no longer on the board), newest completion first, as ` +
    `\`items\`. ${ITEM_FIELDS} ${PAGING_NOTE}`,
    { cursor: S('resume a partial result') },
    (r, a) => r.list('/api/actions/archive', 'items', { cursor: str(a, 'cursor') })),

  tool('ops:read', 'get_action', 'Get action',
    'One action card in full (`item`) with its history (`events`: created, edited, moved, assigned, note, removed; ' +
    'each with actor, note, detail and createdAt). Get ids from list_actions.',
    { id: S('action id, e.g. "TK-1234"') },
    (r, a) => r.get(`/api/actions/${segment(a.id, 'id')}`), ['id']),

  tool('ops:read', 'get_actions_for_record', 'Actions for a record',
    'The action cards linked to one record (open first, then done; at most 100), as `items`.',
    {
      type: S(`the record type: ${LINK_TYPE_HELP}`, { enum: LINK_TYPES }),
      id: S('the record id, e.g. PO-1234, SO-1234, or a uuid for client and lot'),
    },
    (r, a) => r.get('/api/actions/by-record', { type: str(a, 'type'), id: str(a, 'id') }), ['type', 'id']),

  // ── Activity (the audit trail) ────────────────────────────────────────────
  tool('ops:read', 'list_activity', 'Activity log',
    `The workspace audit trail: who changed what, and when, newest first, merged from six ledgers (area): po ` +
    `(purchase orders), so (sell orders), inv (inventory lots), price (reference prices), acct (accounting entries) ` +
    `and ebay (eBay listings). Each of \`events\` has id, area, createdAt, kind (the ledger's own event kind), ` +
    `action (normalised: ${ACTIVITY_ACTIONS.join(', ')}), target (record id or part number), targetRef, detail ` +
    `(what changed) and actor { id, name, initials } (null for system changes). \`counts\` is the number of ` +
    `matching events per area plus \`all\`, ignoring the area filter. Manager-only. ${PAGING_NOTE}`,
    {
      area: S('one ledger only', { enum: ACTIVITY_AREAS }),
      areas: S(`comma-separated ledgers to include (${ACTIVITY_AREAS.join(',')}); default all`),
      actor: S('only changes by this user id'),
      action: S('only this normalised action', { enum: ACTIVITY_ACTIONS }),
      since: S('only changes at or after this ISO timestamp, e.g. 2026-12-01 or 2026-12-01T08:00:00Z'),
      q: S('free-text search on record id, part number, names'),
      cursor: S('resume a partial result'),
    },
    async (r, a) => {
      const actor = str(a, 'actor');
      if (actor && !UUID_RE.test(actor)) throw new Error('actor must be a user id (uuid)');
      const cursor = str(a, 'cursor');
      const query = {
        area: str(a, 'area'), areas: str(a, 'areas'), actor, action: str(a, 'action'),
        since: str(a, 'since'), q: str(a, 'q'),
      };
      const res = await r.list('/api/activity', 'events', { ...query, cursor });
      // The route counts only on its first page; past one page the merged
      // result carries the last page's fields, so fetch the counts once more.
      if (res.counts === undefined && !cursor) {
        const first = await r.get('/api/activity', { ...query, limit: '1' });
        return { counts: first.counts, ...res };
      }
      return res;
    }),

  // ── Home ──────────────────────────────────────────────────────────────────
  tool('ops:read', 'get_home_summary', 'Home summary',
    'What is waiting on the connector\'s user, as the ERP\'s Home page shows it: `role` and, for a manager, ' +
    '`manager` with inbound (packages moving / needing a hand, arriving by tomorrow, pickups, items), review ' +
    '(POs in Reviewing: count, mine, items with lines checked and open AI findings), reverts (purchaser edits not ' +
    'yet acknowledged), readyToPay (count and commission owed, USD), sales (sell orders in Draft, Packing, ' +
    'Shipped, Awaiting payment; packingItems), signoffs (orders awaiting this manager\'s sign-off), bank (unlinked ' +
    'outgoing transactions, their USD amount, disputes), rmb (accounting entries for me to review, queries asked of ' +
    'me), cashFlow (hand-paid purchases and commissions with no ledger entry) and queues (open after-sales, ' +
    'pending transfers, new web enquiries). Lists hold at most 6 items; the counts are complete.',
    {},
    (r) => r.get('/api/home')),

  // ── Fleet (the Facebook search fleet's analysis) ──────────────────────────
  tool('ops:read', 'get_fleet_stats', 'Fleet stats',
    'The Facebook Marketplace search fleet\'s analysis, read from the ERP\'s own records (nothing is sent to the ' +
    'fleet). health: { ok, tables, mirror, mirror_live }. funnel: per Eastern day (days with searches only), ' +
    'searches, cards, title_pass, opened, keyword_pass, fresh, reviewed, passed, withheld, alerted, counted, ' +
    'carded (later stages are null on a day no search reported them). engineLoss: account loss per browser ' +
    'engine over the window (account_days, losses by state, total_losses, losses_per_100_account_days) plus ' +
    '`retro`, the baseline from stint endings. cohorts: the supplier scorecard, or with pilot that pilot\'s arms ' +
    'and accounts (claimed, reached_healthy, lost_24h / lost_7d counts, searches). Counts only, never a verdict. ' +
    'Manager-only.',
    {
      funnelDays: S('funnel window in days, 1 to 92; default 14'),
      days: S('engine-loss and cohort window in days, 1 to 365; default 30'),
      pilot: S('a pilot id for the cohort report; omit for the supplier scorecard'),
    },
    async (r, a) => {
      // The fleet routes put the reason in `detail`, which the bridge drops,
      // so say it here.
      const whole = (k: string, max: number) => {
        const v = str(a, k);
        if (v !== undefined && !(/^\d+$/.test(v) && +v >= 1 && +v <= max)) {
          throw new Error(`${k} must be a whole number from 1 to ${max}`);
        }
        return v;
      };
      const funnelDays = whole('funnelDays', 92);
      const days = whole('days', 365);
      const pilot = str(a, 'pilot');
      if (pilot !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(pilot)) {
        throw new Error('pilot must be 1 to 64 letters, digits, dots, dashes or underscores');
      }
      return {
        health: await r.get('/api/fleet/health'),
        funnel: (await r.get('/api/fleet/stats/funnel', { days: funnelDays })).days,
        engineLoss: await r.get('/api/fleet/stats/engine-loss', { days }),
        cohorts: await r.get('/api/fleet/stats/cohorts', { days, pilot }),
      };
    }),
];
