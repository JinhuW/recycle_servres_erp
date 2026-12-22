import { describe, it, expect } from 'vitest';
import { I18N } from './i18n';
import zh from './i18n.zh';
import { fmtUSD } from './format';
import {
  payerUnbacked,
  costPayerLabel, createdEventParts, fieldLabel, inTransitDetail, linePhotoEventDetail, managerChangedLine,
  ownerChangedLine, profitTone, renderValue, signedUSD0, trackingNote, orderCost, listedProfit,
  categoryName, changeLine, poStatusLabel, sellStatusLabel,
} from './orderPresentation';
import { API_ERROR_KEYS } from './apiErrors';
import { LINE_STATUSES, ORDER_STATUSES, SOLD_LABEL } from './status';
import type { PackageTracking } from './types';

// Stands in for useT: names the key it was asked for and the count it was
// given, which is what these assertions are actually about.
const t = (key: string, vars?: Record<string, string | number>) =>
  vars && 'n' in vars ? `${key}(${vars.n})` : key;

describe('profitTone', () => {
  it('reads negative when the fees outrun the priced margin', () => {
    expect(profitTone(-195)).toBe('neg');
  });

  it('reads positive at zero and above', () => {
    expect(profitTone(0)).toBe('pos');
    expect(profitTone(1200)).toBe('pos');
  });
});

describe('signedUSD0', () => {
  it('puts a minus before the currency, not inside it', () => {
    expect(signedUSD0(-195)).toBe('−$195');
  });

  it('signs a gain', () => {
    expect(signedUSD0(1200)).toBe('+$1,200');
  });

  it('leaves zero unsigned', () => {
    expect(signedUSD0(0)).toBe('$0');
  });
});

describe('createdEventParts', () => {
  it('drops a category the draft never had', () => {
    expect(createdEventParts({ category: null, lineCount: 0, qty: 0 }, t)).toEqual([]);
  });

  it('lists category, lines and units when the order was created with them', () => {
    expect(createdEventParts({ category: 'RAM', lineCount: 3, qty: 12 }, t))
      .toEqual(['RAM', 'acNLines(3)', 'acNUnits(12)']);
  });

  it('uses the singular key for one line and one unit', () => {
    expect(createdEventParts({ category: 'SSD', lineCount: 1, qty: 1 }, t))
      .toEqual(['SSD', 'acNLine(1)', 'acNUnit(1)']);
  });

  it('shows the category alone on a backfilled row', () => {
    expect(createdEventParts({ backfilled: true, category: 'HDD', lineCount: 9, qty: 40 }, t))
      .toEqual(['HDD']);
  });

  it('names the purchaser when a manager filed the order for them', () => {
    const tt = (key: string, vars?: Record<string, string | number>) =>
      vars ? `${key}(${Object.values(vars).join(',')})` : key;
    expect(createdEventParts(
      { category: 'RAM', lineCount: 1, qty: 2, onBehalfOfName: 'Marcus Wright' }, tt,
    )).toEqual(['RAM', 'acNLine(1)', 'acNUnits(2)', 'acCreatedFor(Marcus Wright)']);
  });
});

// tests/i18nCoverage.test.ts only scans for `t('literal')`, so a key picked by
// a ternary — every key on this path — is invisible to it. A missing one would
// print its own slug on the row, which is the bug these events already had.
describe('the keys the audit rows name', () => {
  it('are entries in both dictionaries', () => {
    const asked = new Set<string>(['acPhotoAdded', 'acPhotoRemoved']);
    const spy = (key: string) => { asked.add(key); return key; };
    createdEventParts({ category: 'RAM', lineCount: 1, qty: 1 }, spy);
    createdEventParts({ category: 'RAM', lineCount: 2, qty: 2 }, spy);
    createdEventParts({ category: 'RAM', lineCount: 1, qty: 1, onBehalfOfName: 'X' }, spy);
    const missing = [...asked].filter(k => !(k in I18N.en!) || !(k in zh));
    expect(missing).toEqual([]);
  });
});

describe('fieldLabel', () => {
  it('names purchase- and sell-order fields from the one map', () => {
    expect(fieldLabel('commission_paid_by')).toBe('Commission paid by');
    expect(fieldLabel('paid_by')).toBe('Paid by');
    expect(renderValue('payment', 'company', 'en-US')).toBe('Business Account');
  });

  it('names the cost payer: the Business Account, the person, or the old Self-paid', () => {
    const t = (k: string) => k;
    expect(costPayerLabel({ payment: 'company' }, t)).toBe('payBusiness');
    expect(costPayerLabel({ payment: 'company' }, t, true)).toBe('payBusinessShort');
    expect(costPayerLabel({ payment: 'self', paidBy: { id: 'u1', name: 'Tim' } }, t)).toBe('Tim');
    expect(costPayerLabel({ payment: 'self' }, t)).toBe('paySelf');
    expect(fieldLabel('payment_received_by')).toBe('Payment received by');
    expect(fieldLabel('handoff_by')).toBe('Picked up by');
    expect(fieldLabel('not_a_column')).toBe('not_a_column');
  });

  it('reads a sell line\'s unit price as money', () => {
    expect(renderValue('unit_price', 12.5, 'en-US')).toBe(fmtUSD(12.5, 'en-US'));
  });
});

describe('ownerChangedLine', () => {
  it('reads old owner → new owner from the snapshotted names', () => {
    expect(ownerChangedLine({ from: 'Alex Chen', to: 'Marcus Wright' }))
      .toBe('Alex Chen → Marcus Wright');
  });

  it('shows a dash for a name the event never captured', () => {
    expect(ownerChangedLine({ to: 'Marcus Wright' })).toBe('— → Marcus Wright');
  });
});

describe('managerChangedLine', () => {
  it('names the first manager, then who took over from whom', () => {
    expect(managerChangedLine({ from: null, to: 'Alex Chen' }, t)).toBe('acManagerSet');
    expect(managerChangedLine({ from: 'Alex Chen', to: 'Sofia Reyes' }, t)).toBe('acManagerTook');
  });
});

describe('linePhotoEventDetail', () => {
  it('names the file, its size and its type', () => {
    expect(linePhotoEventDetail({
      lineId: 'l1', photoId: 'p1', filename: 'label.jpg', size: 245760, mime: 'image/jpeg',
    })).toBe('label.jpg · 240.0 KB · image/jpeg');
  });

  it('carries only the filename a removal records', () => {
    expect(linePhotoEventDetail({ lineId: 'l1', photoId: 'p1', filename: 'label.jpg' }))
      .toBe('label.jpg');
  });
});

describe('inTransitDetail', () => {
  const ups: PackageTracking = {
    carrier: 'UPS', trackingNumber: '1Z999AA10123456784',
    trackingUrl: 'https://www.ups.com/track?tracknum=1Z999AA10123456784',
  };

  it('names the carrier and links its tracking page', () => {
    expect(inTransitDetail({ lifecycle: 'in_transit', handoffMethod: 'label', tracking: ups }, t))
      .toEqual({ text: 'UPS', href: ups.trackingUrl });
  });

  it('says Local for a pickup, with nowhere to go', () => {
    expect(inTransitDetail({ lifecycle: 'in_transit', handoffMethod: 'pickup', tracking: null }, t))
      .toEqual({ text: 'inboundLocal', href: null });
  });

  it('prefers a box on file over the recorded method', () => {
    expect(inTransitDetail({ lifecycle: 'in_transit', handoffMethod: 'pickup', tracking: ups }, t)?.text)
      .toBe('UPS');
  });

  it('adds nothing to a PO that left Draft before the hand-off existed', () => {
    expect(inTransitDetail({ lifecycle: 'in_transit' }, t)).toBeNull();
    expect(inTransitDetail({ lifecycle: 'in_transit', handoffMethod: null, tracking: null }, t)).toBeNull();
  });

  it('adds nothing on any other stage', () => {
    expect(inTransitDetail({ lifecycle: 'reviewing', handoffMethod: 'label', tracking: ups }, t)).toBeNull();
    expect(inTransitDetail({ lifecycle: 'draft', handoffMethod: 'pickup', tracking: null }, t)).toBeNull();
  });
});

describe('trackingNote', () => {
  // Names the key and the ETA it was handed, which is what these are about.
  const tt = (key: string, vars?: Record<string, string | number>) =>
    vars && 'eta' in vars ? `${key}(${vars.eta})` : key;

  it('gives the expected delivery date once the carrier has one', () => {
    // A carrier ETA is a calendar date; its UTC-midnight round trip must not
    // slip to the previous day in a western timezone.
    expect(trackingNote({ status: 'in_transit', trackingEta: '2026-09-22T00:00:00.000Z' }, tt, 'en-US'))
      .toBe('shipEstDelivery(Tue, Sep 22)');
  });

  it('says delivered or exception over any ETA — the chip alone would be stale', () => {
    expect(trackingNote({ status: 'delivered', trackingEta: '2026-09-22T00:00:00.000Z' }, tt, 'en-US'))
      .toBe('shipStatusDelivered');
    expect(trackingNote({ status: 'exception', trackingEta: null }, tt, 'en-US'))
      .toBe('shipStatusException');
  });

  it('says nothing before the first scan, and on a row from an older backend', () => {
    expect(trackingNote({ status: 'purchased', trackingEta: null }, tt, 'en-US')).toBeNull();
    expect(trackingNote({}, tt, 'en-US')).toBeNull();
  });
});

describe('payerUnbacked', () => {
  const lina = { id: 'u1' };
  const cost = { userId: 'p1', payment: 'self' as const, paidBy: lina, linkedPaid: null, acctPaidCost: 0 };
  it('flags a manager-paid cost with no RMB entry and no bank row', () => {
    expect(payerUnbacked(cost, 'purchase')).toBe(true);
    expect(payerUnbacked({ ...cost, acctPaidCost: 1450 }, 'purchase')).toBe(false);
    expect(payerUnbacked({ ...cost, linkedPaid: 400 }, 'purchase')).toBe(false);
    expect(payerUnbacked({ ...cost, payment: 'company', paidBy: null }, 'purchase')).toBe(false);
    expect(payerUnbacked({ ...cost, paidBy: null }, 'purchase')).toBe(false);
    // The purchaser paid it themselves: not a manager's money.
    expect(payerUnbacked({ ...cost, paidBy: { id: 'p1' } }, 'purchase')).toBe(false);
  });
  it('flags a manager-paid commission with no RMB entry', () => {
    const c = { userId: 'p1', payment: 'company' as const, commissionPaidBy: { kind: 'manager' as const }, acctPaidCommission: 0 };
    expect(payerUnbacked(c, 'commission')).toBe(true);
    expect(payerUnbacked({ ...c, acctPaidCommission: 100 }, 'commission')).toBe(false);
    expect(payerUnbacked({ ...c, commissionPaidBy: { kind: 'company' as const } }, 'commission')).toBe(false);
    expect(payerUnbacked({ ...c, commissionPaidBy: null }, 'commission')).toBe(false);
  });
  it('never flags for a reader without the figures', () => {
    expect(payerUnbacked({ ...cost, acctPaidCost: undefined }, 'purchase')).toBe(false);
    expect(payerUnbacked({ userId: 'p1', payment: 'self', commissionPaidBy: { kind: 'manager' } }, 'commission')).toBe(false);
  });
});

// Reads the Chinese table the way t() does, falling back to the key itself so
// a missing entry shows up as a key in the expectation.
const tZh = (k: string, vars?: Record<string, string | number>) => {
  let out = zh[k] ?? k;
  for (const [n, v] of Object.entries(vars ?? {})) out = out.split('{' + n + '}').join(String(v));
  return out;
};

describe('status, category and field words in Chinese', () => {
  it('names every PO stage, line status and the Sold flag', () => {
    for (const s of [...ORDER_STATUSES, ...LINE_STATUSES, SOLD_LABEL, 'Mixed']) {
      expect(poStatusLabel(s, tZh)).not.toMatch(/[A-Za-z]/);
    }
    expect(poStatusLabel('Ready to Pay', tZh)).toBe('待付佣金');
  });

  it('names every sell-order status, with the short chip form for Awaiting payment', () => {
    for (const s of ['Draft', 'Packing', 'Shipped', 'Awaiting payment', 'Done', 'Closed']) {
      expect(sellStatusLabel(s, tZh)).not.toMatch(/[A-Za-z]/);
    }
    const tEn = (k: string) => I18N.en![k] ?? k;
    expect(sellStatusLabel('Awaiting payment', tEn, true)).toBe('Awaiting pay');
    expect(sellStatusLabel('Awaiting payment', tEn)).toBe('Awaiting payment');
    expect(sellStatusLabel('Someday', tEn)).toBe('Someday');
  });

  it('translates Other and leaves the hardware ids alone', () => {
    expect(categoryName('Other', tZh)).toBe('其他');
    expect(categoryName('RAM', tZh)).toBe('RAM');
  });

  it('reads field names and enum values from the dictionary', () => {
    expect(changeLine({ field: 'payment', from: 'company', to: 'self' }, 'zh-CN', tZh)).toBe('付款方式: 公司账户 → 自付');
    expect(fieldLabel('not_a_column', tZh)).toBe('not_a_column');
  });

  it('has both languages for every backend error it can show', () => {
    const missing = API_ERROR_KEYS.filter(k => !(k in I18N.en!) || !(k in zh));
    expect(missing).toEqual([]);
  });
});

describe('the phone list row figures', () => {
  const po = { goodsTotal: 515, totalCost: null, otherFees: 0, lineCount: 4, unpricedLineCount: 4, profit: 0 };

  it('leads with what the PO cost, fees included', () => {
    expect(orderCost(po)).toBe(515);
    expect(orderCost({ ...po, otherFees: 12.5 })).toBe(527.5);
    expect(orderCost({ ...po, goodsTotal: undefined, totalCost: 300 })).toBe(300);
  });

  it('states no cost for a PO with nothing on it, rather than $0', () => {
    expect(orderCost({ ...po, goodsTotal: 0, lineCount: 0 })).toBeNull();
    expect(orderCost({ ...po, goodsTotal: 0, lineCount: 0, otherFees: 20 })).toBe(20);
  });

  it('states no profit until a line is priced', () => {
    expect(listedProfit(po)).toBeNull();
    expect(listedProfit({ ...po, lineCount: 0, unpricedLineCount: 0 })).toBeNull();
    expect(listedProfit({ ...po, unpricedLineCount: 1, profit: -40 })).toBe(-40);
    expect(listedProfit({ ...po, unpricedLineCount: undefined, profit: 693 })).toBe(693);
  });
});
