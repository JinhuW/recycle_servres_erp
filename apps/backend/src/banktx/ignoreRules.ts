// Manager-taught ignores (bank_ignore_rules). A rule is a case-insensitive
// "contains" on counterparty or description, optionally pinned to one source.
// Every sync and every rule edit runs the whole set: a row that two rules
// match must keep its ignore when one of them goes.

import type { SqlLike } from '../db';
import { openRowFrag, unlinkedFrag } from './match';

type Db = SqlLike;

export type IgnoreRuleInput = { source: 'mercury' | 'paypal' | null; pattern: string };

// A two-letter "contains" hits half the ledger ("AW" is in every Hawaii
// charge); three is the shortest real merchant name (AWS, UPS).
export const RULE_PATTERN_MIN = 3;

// position() rather than ILIKE: a `%` or `_` typed into a pattern means the
// character, and escaping it in SQL that reads the pattern off a row is
// clumsier than not needing to.
export function ignoreRuleMatchFrag(sql: Db, legAlias: string, rule: IgnoreRuleInput | string) {
  const bt = sql(legAlias);
  const source = typeof rule === 'string' ? sql`${sql(rule)}.source` : sql`${rule.source}::text`;
  const pattern = typeof rule === 'string' ? sql`${sql(rule)}.pattern` : sql`${rule.pattern}::text`;
  return sql`
    (${source} IS NULL OR ${bt}.source = ${source})
    AND (position(lower(${pattern}) IN lower(COALESCE(${bt}.counterparty, ''))) > 0
      OR position(lower(${pattern}) IN lower(COALESCE(${bt}.description, ''))) > 0)`;
}

// Open rows only — the same set the Unlinked tile counts — minus rows a human
// gave back (no_auto_ignore) and rows another transaction of whose payment is
// linked or was given back (ignoring part of a payment is the state /ignore
// refuses, and that transaction's verdict is the payment's).
//
// A payment with a case open or money still moving is never a rule's: a
// disputed charge is exactly the one someone has to look at, and a pending one
// can still turn into something else. The next sync after it settles takes it.
function eligibleFrag(sql: Db, legAlias: string) {
  const bt = sql(legAlias);
  return sql`
    -- A bill partly filed as fees is in a person's hands.
    ${openRowFrag(sql, legAlias)} AND ${unlinkedFrag(sql, legAlias)} AND NOT ${bt}.no_auto_ignore
    AND NOT EXISTS (
      SELECT 1 FROM bank_transactions sib
      WHERE sib.payment_id = ${bt}.payment_id AND sib.id <> ${bt}.id
        AND (sib.linked_at IS NOT NULL OR sib.no_auto_ignore))
    AND NOT EXISTS (
      SELECT 1 FROM bank_transactions g
      WHERE g.payment_id = ${bt}.payment_id
        AND (g.dispute IS NOT NULL OR g.settle_status = 'pending'))`;
}

// What a rule would take if it were saved now, as payments: the same
// predicate the apply pass runs, so the preview and the result agree.
export async function previewIgnoreRule(sql: Db, rule: IgnoreRuleInput) {
  const [agg] = await sql<{ count: number }[]>`
    SELECT COUNT(DISTINCT bt.payment_id)::int AS count FROM bank_transactions bt
    WHERE ${ignoreRuleMatchFrag(sql, 'bt', rule)} AND ${eligibleFrag(sql, 'bt')}`;
  const sample = await sql<{
    id: string; source: string; posted_at: Date; amount: number;
    counterparty: string | null; description: string | null; currency: string;
  }[]>`
    SELECT * FROM (
      SELECT DISTINCT ON (bt.payment_id)
             bt.id, bt.source, bt.posted_at, bt.amount::float AS amount, bt.counterparty, bt.description, bt.currency
      FROM bank_transactions bt
      WHERE ${ignoreRuleMatchFrag(sql, 'bt', rule)} AND ${eligibleFrag(sql, 'bt')}
      ORDER BY bt.payment_id, (bt.source = 'paypal') DESC, bt.id
    ) p
    ORDER BY p.posted_at DESC, p.id DESC
    LIMIT 5`;
  return { count: agg.count, sample };
}

// Applies every rule. Returns the number of rows ignored by this pass.
export async function applyIgnoreRules(tx: Db): Promise<number> {
  const hit = await tx`
    UPDATE bank_transactions bt
    SET ignored = TRUE, ignore_rule_id = r.id
    FROM bank_ignore_rules r
    WHERE ${ignoreRuleMatchFrag(tx, 'bt', 'r')} AND ${eligibleFrag(tx, 'bt')}`;
  // The rest of the payment goes with it, under the same rule, even when the
  // rule matched only the display leg (a Mercury settlement reads "PAYPAL …").
  // Not limited to this pass's rows: autoPair lets a rule-ignored charge pair
  // with a settlement that arrives syncs later, and that leg is taken here.
  const spread = await tx`
    UPDATE bank_transactions bt
    SET ignored = TRUE, ignore_rule_id = s.ignore_rule_id
    FROM bank_transactions s
    WHERE s.ignore_rule_id IS NOT NULL AND s.ignored
      AND bt.payment_id = s.payment_id AND bt.id <> s.id
      AND NOT bt.ignored AND ${unlinkedFrag(tx, 'bt')} AND NOT bt.no_auto_ignore`;
  return hit.count + spread.count;
}

// Gives a rule's rows back. The caller re-runs applyIgnoreRules afterwards so
// another rule that also matches them can claim them again.
export async function revertIgnoreRule(tx: Db, ruleId: string): Promise<number> {
  const r = await tx`
    UPDATE bank_transactions
    SET ignored = FALSE, ignore_rule_id = NULL
    WHERE ignore_rule_id = ${ruleId}`;
  return r.count;
}
