// Cross-ledger activity vocabulary — shared by the union query in
// apps/backend/src/routes/activity.ts and the register UI in
// apps/frontend/src/pages/desktop/DesktopActivity.tsx.
//
// The audit ledgers name the same human concept differently:
// order_events says `advanced`, sell_order_events says `status_changed`,
// inventory_events says `status`. The Activity page presents one word, so the
// raw kind → action mapping lives here rather than being written twice and
// drifting. The backend also inverts this map to turn `?action=status` into
// the set of raw kinds to filter each branch on.

export const ACTIVITY_AREAS = ['po', 'so', 'inv', 'price', 'acct', 'ebay'] as const;
export type ActivityArea = (typeof ACTIVITY_AREAS)[number];

export const ACTIVITY_ACTIONS = [
  'created', 'status', 'edited', 'added',
  'removed', 'priced', 'moved', 'archived', 'note',
  // The Accounting book's sign-offs and the questions that hold one up.
  'reviewed', 'queried',
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

// Raw `kind` column value → normalised action, per ledger. `ref_price_events`
// has no kind column at all (only price/source/note), so the price ledger is
// absent here — every one of its rows is synthesised as `priced`.
export const ACTIVITY_KIND_MAP: Record<
  Exclude<ActivityArea, 'price'>,
  Record<string, ActivityAction>
> = {
  po: {
    created:             'created',
    submitted:           'status',
    advanced:            'status',
    reverted:            'status',
    revert_ack:          'status',
    line_added:          'added',
    line_removed:        'removed',
    line_edited:         'edited',
    meta_changed:        'edited',
    owner_changed:       'edited',
    manager_changed:     'edited',
    status_meta_changed: 'note',
    // Not `note` like the status attachment above: that kind covers a note and
    // a file under one name and can only be generalised, while these two say
    // which way the photo went.
    line_photo_added:    'added',
    line_photo_removed:  'removed',
    archived:            'archived',
    unarchived:          'archived',
    box_check_flagged:   'note',
    ai_review_done:      'note',
    // Units found beyond a lot, added at $0 as a lot of their own.
    line_found:          'added',
  },
  so: {
    created:             'created',
    status_changed:      'status',
    closed:              'status',
    reopened:            'status',
    line_added:          'added',
    line_removed:        'removed',
    line_edited:         'edited',
    meta_changed:        'edited',
    price_adjusted:      'priced',
    status_meta_changed: 'note',
    // Files on the order itself, which way they went, as the PO's line photos.
    attachment_added:    'added',
    attachment_removed:  'removed',
    archived:            'archived',
    unarchived:          'archived',
    stock_found:         'added',
    lines_moved:         'moved',
  },
  inv: {
    created:     'created',
    status:      'status',
    received:    'status',
    reopened:    'status',
    edited:      'edited',
    priced:      'priced',
    transferred: 'moved',
    // Units put on, or handed back from, an eBay listing.
    ebay_listed: 'moved',
    ebay_ended:  'moved',
    found:       'added',
  },
  // Voiding takes an entry out of the book and restoring puts it back: its
  // standing changes, so both read as a status move.
  acct: {
    created:         'created',
    edited:          'edited',
    unlinked:        'edited',
    voided:          'status',
    restored:        'status',
    reviewed:        'reviewed',
    unreviewed:      'reviewed',
    queried:         'queried',
    answered:        'queried',
    query_withdrawn: 'queried',
    attachment_added:   'added',
    attachment_removed: 'removed',
  },
  ebay: {
    created:        'created',
    edited:         'edited',
    listed:         'status',
    sold:           'status',
    ended:          'status',
    sale_detected:  'added',
    sale_confirmed: 'added',
    sale_dismissed: 'removed',
  },
};

// Raw kinds in `area` that normalise to `action`. Empty means the action can't
// occur in that ledger — callers must treat that as "match nothing", not
// "match everything", or an action filter would silently widen to a whole
// ledger. The price ledger is entirely `priced`, so it has no kind list.
export function kindsForAction(
  area: Exclude<ActivityArea, 'price'>,
  action: ActivityAction,
): string[] {
  return Object.entries(ACTIVITY_KIND_MAP[area])
    .filter(([, a]) => a === action)
    .map(([kind]) => kind);
}
