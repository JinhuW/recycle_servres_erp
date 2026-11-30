import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WechatDaySummary } from '@recycle-erp/shared';
import { FlowCard } from './WechatMarketCards';

// Rendered to markup without a DOM; with no language provider `t` returns
// its key.

const day = (date: string, buyers: number, partial = false): WechatDaySummary => ({
  date,
  windowStart: `${date}T05:00:00.000Z`,
  windowEnd: `${date}T23:00:00.000Z`,
  degraded: false,
  pushedAt: `${date}T23:30:00.000Z`,
  totals: {
    messages: 100, groupsTotal: 2, groupsActive: 2, candidates: 50, posts: 40,
    buyPosts: buyers * 2, sellPosts: buyers * 2, buyers, sellers: buyers,
    buyQty: null, sellQty: null, buyQtyPosts: null, sellQtyPosts: null,
    buyOnly: null, sellOnly: null, both: null, newBuyers: null, newSellers: null,
  },
  pointCount: 0,
  storedPoints: 0,
  partial,
  readThrough: `${date}T23:00:00.000Z`,
});

const card = (summary: WechatDaySummary, prev: WechatDaySummary | null) =>
  renderToString(<FlowCard summary={summary} prev={prev} locale="en-US" />);

describe('Buyers & sellers card', () => {
  it('shows the change against the day before on a full day', () => {
    const html = card(day('2026-11-28', 10), day('2026-11-27', 20));
    expect(html).toContain('−50%');
    expect(html).toContain('wxFlowSub');
    expect(html).not.toContain('wxFlowSoFar');
  });

  it('shows no change on a partial day, and says it is the day so far', () => {
    const html = card(day('2026-11-28', 10, true), day('2026-11-27', 20));
    expect(html).not.toContain('%</small>');
    expect(html).not.toContain('−50%');
    expect(html).toContain('wxFlowSoFar');
  });

  it('shows no change against a partial day before', () => {
    const html = card(day('2026-11-28', 10), day('2026-11-27', 20, true));
    expect(html).not.toContain('−50%');
    expect(html).toContain('wxFlowSub');
  });
});
