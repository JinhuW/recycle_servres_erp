// Reddit leads, Reddit tracker matches, Facebook chat threads and eBay, read through the SPA's own GET routes (leads:read).
// See bridgeKit.ts for the helpers and docs/superpowers/plans/2026-12-05-mcp-full-coverage.md
// for which routes belong here.
//
// Left out on purpose: the tracker's settings, secrets, LLM keys and rules;
// fb-chat media, Telegram, config, devices and /push/*.

import { segment } from '../bridge';
import { type Args, type BridgedTool, OFFSET_ARG, PAGING_NOTE, S, offsetArg, sliceBySize, str, tool, withinCap } from './bridgeKit';

const SCOPE = 'leads:read' as const;

/**
 * A Reddit username from a tool argument. Reddit allows 3 to 20 of letters,
 * digits, '_' and '-' (older names are as short as 2); the leads table keys
 * them lower-cased with no `u/`, 2 to 30 long (isRedditName). Everything that
 * passes is also a plain path segment.
 */
function redditName(a: Args, name: string): string {
  const raw = a[name];
  const key = typeof raw === 'string' ? raw.trim().replace(/^\/?u\//i, '').toLowerCase() : '';
  if (!/^[a-z0-9_-]{2,30}$/.test(key)) {
    throw new Error(`${name} must be a Reddit username (letters, digits, '_' or '-'), with or without u/`);
  }
  return encodeURIComponent(key);
}

// Facebook signs its image URLs and they expire, and the hub's stored copies
// are served only to a browser session, so a message carries photo counts.
type FbMessage = { images?: unknown; media?: unknown; [k: string]: unknown };
const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
function withoutPhotos({ images, media, ...m }: FbMessage) {
  return { ...m, photos: count(images), storedPhotos: count(media) };
}

// The relaying Chrome's IP, user agent and device id identify the machine,
// not the account; an agent has no use for them.
type FbAccount = { device?: { label?: unknown; status?: unknown; ext_version?: unknown; last_seen_at?: unknown } | null };
function accountView({ device, ...a }: FbAccount & Record<string, unknown>) {
  return {
    ...a,
    device: device
      ? { label: device.label, status: device.status, ext_version: device.ext_version, last_seen_at: device.last_seen_at }
      : null,
  };
}

const TRACKER_NOTE =
  'Answered live by the Reddit tracker, a separate service: if it is down or not configured this tool fails ' +
  'with the reason, and the ERP\'s own Reddit lead tools still work.';

export const LEADS_TOOLS: BridgedTool[] = [
  // ── Reddit leads (the ERP's own tables) ───────────────────────────────────
  tool(SCOPE, 'list_reddit_leads', 'List Reddit leads',
    'Every Reddit seller on Leads ▸ Reddit (sellers found in the swap subreddits\' trade-bot records), most ' +
    'confirmed sales first. Each lead: username (lower-cased key), name, sales and buys (confirmed trades), ' +
    'recordSource, subreddits, lastDeal (YYYY-MM-DD), itemsSold (up to eight recent items), latestPostTitle / ' +
    'latestPostUrl and trackerAlerts (the Reddit tracker\'s alerts on them), and the pipeline: claimed, holderId / ' +
    'holderName (the purchaser working it), claimedAt and dmAt (epoch ms), stage (claimed, dm, replied, talks, won), ' +
    'closed (\'\' open, nostock, lost, optout), followUp (YYYY-MM-DD), lastReply (the seller\'s last reply as the ' +
    'holder logged it) and optedOut (asked not to be contacted). Also `today` (Denver), and firstDmsToday / ' +
    'firstDmCap: the CALLER\'s own first DMs today against the daily cap. Plus `attention`: how many leads the ' +
    'caller holds that wait on them (a first DM or a follow-up due). `total` is every lead; if `complete` is ' +
    'false the answer stopped at its size cap, so call again with offset = nextOffset for the rest.',
    { offset: OFFSET_ARG },
    async (r, a) => {
      const offset = offsetArg(a);
      // The route answers every lead, far past the cap; the slice is cut here.
      const { leads, ...rest } = await r.get('/api/leads/reddit', {}, { cap: false });
      const { n } = await r.get('/api/leads/reddit/attention');
      return sliceBySize({ ...rest, attention: n }, 'leads', leads ?? [], offset);
    }),

  tool(SCOPE, 'get_reddit_lead', 'Get Reddit lead',
    'One Reddit seller: `lead` (the fields list_reddit_leads gives), `history` (the newest 200 pipeline events: ' +
    'at in epoch ms, actor, kind such as claimed, dm, reply, stage, follow_up, closed, released, reopened, and ' +
    'detail, e.g. the seller\'s reply text or the new stage) and `buyers` (the trade-bot buyers this seller sold ' +
    'to, top buyers first). Usernames are case-insensitive; a leading u/ is fine.',
    { username: S('the seller\'s Reddit username') },
    (r, a) => r.get(`/api/leads/reddit/${redditName(a, 'username')}`), ['username']),

  tool(SCOPE, 'list_reddit_buyers', 'List Reddit buyers',
    'Reddit buyers from the last trade-bot harvest, most confirmed buys first: username, name, buys, sales and ' +
    'sellers (how many distinct sellers they bought from). `total` is every buyer; if `complete` is false the ' +
    'answer stopped at its size cap, so call again with offset = nextOffset for the rest.',
    { offset: OFFSET_ARG },
    async (r, a) => {
      const offset = offsetArg(a);
      const { buyers, ...rest } = await r.get('/api/leads/reddit/buyers', {}, { cap: false });
      return sliceBySize(rest, 'buyers', buyers ?? [], offset);
    }),

  tool(SCOPE, 'get_reddit_buyer', 'Get Reddit buyer',
    'One Reddit buyer and who they bought from: `buyer` (username, name, buys, sales, sellers) and `sellers`, ' +
    'each with username, name and trades (item, date YYYY-MM-DD, url of the bot\'s confirmation, subreddit), ' +
    'newest trade first. Usernames are case-insensitive; a leading u/ is fine.',
    { username: S('the buyer\'s Reddit username') },
    (r, a) => r.get(`/api/leads/reddit/buyers/${redditName(a, 'username')}`), ['username']),

  // ── Reddit tracker (an outside service, through the ERP's proxy) ─────────
  tool(SCOPE, 'list_tracker_matches', 'List Reddit tracker matches',
    'For-sale posts the Reddit tracker\'s model judged worth buying (what it alerts buyers about), newest ' +
    'discovered first; cross-post duplicates are left out. Each match: redditId, subreddit, title, summary (the ' +
    'model\'s summary), price (the price the model read off the post, as text), url, postedAt, discoveredAt, ' +
    `notifiedAt and status, plus \`count\`. Not cursor-paged: at most \`limit\` rows (default 50, max 500). ${TRACKER_NOTE}`,
    {
      limit: S('how many matches, 1 to 500; default 50'),
      since: S('only matches discovered at or after this ISO 8601 time, e.g. 2026-12-01T00:00:00Z'),
    },
    (r, a) => r.get('/api/tracker/matches', { limit: str(a, 'limit'), since: str(a, 'since') }),
    undefined, { external: true }),

  tool(SCOPE, 'get_tracker_stats', 'Reddit tracker stats',
    'How the Reddit tracker is doing. `stats`: posts (count per status, e.g. new, target, rejected, duplicate, ' +
    'failed; windowed by since), oldestPending (the oldest unjudged post), subreddits (each one\'s poll state), ' +
    'failed (up to 50 posts that failed judging) and lastEvaluateError (the last 4 hours). `analytics` for one ' +
    'window: volume (posts, judged, memory posts, alerts, duplicates, failed, alerts per day), feedback on alerts ' +
    '(good, bad, unreacted), speed (median and p90 minutes to alert), demand (posts buyers PM\'d about, and hot ' +
    'memory posts it missed), the missed and other hot posts, per-subreddit and per-prompt-version numbers, and ' +
    `a time series. ${TRACKER_NOTE}`,
    {
      window: S('analytics window; default 7d', { enum: ['24h', '7d', '30d'] }),
      since: S('window the status counts to posts discovered at or after this ISO 8601 time'),
    },
    async (r, a) => ({
      stats: await r.get('/api/tracker/stats', { since: str(a, 'since') }),
      analytics: await r.get('/api/tracker/analytics', { window: str(a, 'window') }),
    }),
    undefined, { external: true }),

  // ── Facebook Marketplace chats (the ERP's chat hub) ──────────────────────
  tool(SCOPE, 'get_fb_chat_summary', 'Facebook chat summary',
    'The two counts on the Leads ▸ Facebook sidebar: unread (chats with an unread buyer message, all accounts) ' +
    'and pending_devices (Chrome extensions waiting for approval).',
    {},
    (r) => r.get('/api/fb-chat/summary')),

  tool(SCOPE, 'list_fb_chat_accounts', 'List Facebook chat accounts',
    'The Facebook accounts whose Marketplace chats the hub relays: id, no (the # badge), fb_uid, label, ' +
    'ext_version, restricted (login, checkpoint or blocked when Facebook walled it), last_seen_at, threads, ' +
    'unread, replies_waiting, last_sync_at, paused, stale_after_sec (silent longer than this = not checking in), ' +
    'config_state and photo_replies, and the relaying Chrome (label, status, ext_version, last_seen_at; its IP, ' +
    'user agent and id are left out). Also next_no and latest_ext_version.',
    {},
    async (r) => {
      const res = await r.get('/api/fb-chat/accounts');
      return { ...res, accounts: (res?.accounts ?? []).map(accountView) };
    }),

  tool(SCOPE, 'list_fb_chat_threads', 'List Facebook chats',
    'Facebook Marketplace conversations, most recent activity first: id (pass to get_fb_chat_thread), ' +
    'fb_thread_id, account_id / account_no / account_label, the buyer (buyer_name, buyer_location, rating, ' +
    'rating_count, joined_year), listing_id and listing_title, telegram_topic_url, last_message (direction in = ' +
    'buyer / out = us, source facebook / telegram / erp, author_name, body, images = photo count, send_state, ' +
    'created_at), unread, failed (a reply failed and nothing was sent after) and last_activity_at. Not paged: ' +
    'the route returns the 500 most recent matching threads; narrow with account, filter or q for older ones. ' +
    'If `complete` is false the answer stopped at its size cap: call again with offset = nextOffset for the rest.',
    {
      account: S('only this account\'s chats: an account id from list_fb_chat_accounts'),
      filter: S('which chats; default all', { enum: ['all', 'unread', 'failed'] }),
      q: S('search buyer name, listing title and message text'),
      offset: OFFSET_ARG,
    },
    async (r, a) => {
      const offset = offsetArg(a);
      const { threads, ...rest } = await r.get('/api/fb-chat/threads',
        { account: str(a, 'account'), filter: str(a, 'filter'), q: str(a, 'q') }, { cap: false });
      return sliceBySize(rest, 'threads', threads ?? [], offset);
    }),

  tool(SCOPE, 'get_fb_chat_thread', 'Get Facebook chat',
    'One Marketplace conversation in full: `thread` (as list_fb_chat_threads), `messages` in chat order (id, seq,' +
    'direction in = buyer / out = us, source facebook / telegram / erp, body, backfill = read as history when the ' +
    'chat was first found, fb_sent_label = Facebook\'s own wording of when, send_state and error for our replies, ' +
    'author_name, tg_user_name, erp_user_id, created_at, sent_at, and photos / storedPhotos as counts: photo URLs ' +
    'are Facebook-signed and expire, and the stored copies open only in the ERP in a browser), and ' +
    '`also_messaged` (the same buyer\'s chats on our other accounts). Reading does not mark it read.',
    { id: S('the thread id from list_fb_chat_threads') },
    async (r, a) => {
      // Measured after the photo URLs go: they are most of a long chat's size.
      const res = await r.get(`/api/fb-chat/threads/${segment(a.id, 'id')}/messages`, {}, { cap: false });
      return withinCap({ ...res, messages: (res?.messages ?? []).map(withoutPhotos) });
    }, ['id']),

  // ── eBay desk ─────────────────────────────────────────────────────────────
  tool(SCOPE, 'list_ebay_listings', 'List eBay listings',
    'Listings on the eBay desk, newest first: id (EB-n), status (Queued, Listed, Sold, Ended), qty, soldQty, ' +
    'remaining, listPrice (USD per unit), title, spec, condition, notes, ebay (sku, offerId, itemId, url), ' +
    'endReason / endNote, detectedSales, createdAt / listedAt / endedAt / soldOutAt, daysListed, daysWaiting ' +
    '(Queued only), createdBy, product (category, label, partNumber, brand, capacity, condition), warehouse, ' +
    'photos and lot (inventoryId, orderId = the PO, productNo, otherListings from the same lot). No cost, ' +
    'supplier or purchaser. `counts` gives every listing per status plus ToConfirm (detected sales waiting). ' +
    `${PAGING_NOTE}`,
    {
      status: S('only this status; ToConfirm = listings with a detected sale to confirm',
        { enum: ['Queued', 'Listed', 'Sold', 'Ended', 'ToConfirm'] }),
      q: S('search EB-#, eBay item #, title, spec and part number'),
      cursor: S('resume a partial result'),
    },
    (r, a) => r.list('/api/ebay/listings', 'rows', { status: str(a, 'status'), q: str(a, 'q'), cursor: str(a, 'cursor') })),

  tool(SCOPE, 'get_ebay_listing', 'Get eBay listing',
    '`listing`: one eBay listing with the fields list_ebay_listings gives, plus lot.stock (the lot\'s units as ' +
    'reservations count them), sales (each: id, qty, unitPrice and fees in USD, ebayOrderId, buyer, soldAt, ' +
    'status Detected / Confirmed / Dismissed, sellOrderId it became, confirmedBy), events (its history: kind, ' +
    'from, to, note, at, actor) and allowedTo (statuses it may move to).',
    { id: S('the listing id, e.g. EB-12') },
    (r, a) => r.get(`/api/ebay/listings/${segment(a.id, 'id')}`), ['id']),

  tool(SCOPE, 'list_ebay_sales', 'List eBay sales',
    'eBay sales in one queue, newest sold first: id, listingId, qty, unitPrice and fees (USD), ebayOrderId, ' +
    'ebayLineItemId, buyer, soldAt, status, sellOrderId (the sell order a confirmed sale became), confirmedBy, ' +
    'the listing (id, status, title, spec, remaining), possibleDuplicateOf (a hand-recorded sale that looks like ' +
    'the same one), dismissedReason and ebayCancelledAt (when the eBay sync saw the buyer\'s order cancelled). ' +
    'Default queue: Detected (sales the eBay sync found, waiting to be confirmed). Returns at most the newest ' +
    '200; for the full sales history of one listing use get_ebay_listing.',
    { status: S('which queue; default Detected', { enum: ['Detected', 'Confirmed', 'Dismissed'] }) },
    async (r, a) => {
      const res = await r.get('/api/ebay/sales', { status: str(a, 'status'), limit: '200' });
      const n = Array.isArray(res?.sales) ? res.sales.length : 0;
      return { count: n, ...(n >= 200 ? { note: 'Capped at the newest 200 sales.' } : {}), ...res };
    }),
];
