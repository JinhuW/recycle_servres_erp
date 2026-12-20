import { describe, it, expect } from 'vitest';
import { applyKind, convertAmount, formMismatch, orderAmount, initialForm, payerLock, pickTarget, previewCny, previewFeeUsd, toRequestBody } from './accountingForm';
import { markDayStarts, owedOnSale, phonePeriod, reviewActions, splitYuan, fmtCny, fmtSignedCny, type AcctEntry, type AcctReview } from './accounting';

const ME = '11111111-1111-1111-1111-111111111111';
const TODAY = '2026-10-21';

describe('the entry form', () => {
  it('opens on the kind it was given, with that kind\'s direction and the record locked', () => {
    const f = initialForm({ meId: ME, today: TODAY, preset: { kind: 'sale', target: { id: 'SO-1', party: 'Acme' } } });
    expect(f).toMatchObject({
      kind: 'sale', direction: 'in', targetLocked: true, counterparty: 'Acme', occurredOn: TODAY, managerId: ME, currency: 'CNY',
    });
    expect(applyKind(f, 'purchase')).toBe(f);
  });

  it('follows the kind\'s direction until the manager flips it, and drops a record of another sort', () => {
    let f = initialForm({ meId: ME, today: TODAY });
    f = pickTarget(applyKind(f, 'purchase'), { id: 'PO-1', party: 'Supplier' });
    expect(f).toMatchObject({ direction: 'out', counterparty: 'Supplier' });
    // Commission names a PO too, but its party and payer are the commission's: the pick goes.
    expect(applyKind(f, 'commission')).toMatchObject({ target: null, counterparty: '' });
    const sale = applyKind(f, 'sale');
    expect(sale).toMatchObject({ direction: 'in', target: null, counterparty: '' });
    const flipped = applyKind({ ...f, direction: 'in', directionTouched: true }, 'sale');
    expect(flipped.direction).toBe('in');
    expect(applyKind({ ...flipped, direction: 'out' }, 'after_sales').direction).toBe('out');
  });

  it("doesn't carry one kind's payer facts into the other", () => {
    const TIM = '22222222-2222-2222-2222-222222222222';
    let f = initialForm({ meId: ME, today: TODAY });
    // The cost was paid from the company's account; the commission may still be Tim's.
    f = pickTarget(applyKind(f, 'purchase'), { id: 'PO-1', payerBusiness: true });
    expect(payerLock(f)).toBe(true);
    const commission = applyKind(f, 'commission');
    expect(commission.target).toBeNull();
    expect(payerLock(commission)).toBe(false);
    expect(pickTarget(commission, { id: 'PO-1', payerId: TIM }).managerId).toBe(TIM);
  });

  it('keeps a counterparty the manager typed when the record changes', () => {
    const f = { ...initialForm({ meId: ME, today: TODAY, preset: { kind: 'purchase' } }), counterparty: 'Typed', counterpartyTouched: true };
    expect(pickTarget(f, { id: 'PO-2', party: 'Other' }).counterparty).toBe('Typed');
  });

  it("opens on the record's payer, unless a manager was picked by hand", () => {
    const TIM = '22222222-2222-2222-2222-222222222222';
    const fromCard = initialForm({ meId: ME, today: TODAY, preset: { kind: 'purchase', target: { id: 'PO-1', payerId: TIM } } });
    expect(fromCard).toMatchObject({ managerId: TIM, managerTouched: false });
    // A record naming nobody is the recorder's.
    expect(initialForm({ meId: ME, today: TODAY, preset: { kind: 'purchase', target: { id: 'PO-1', payerId: null } } }).managerId).toBe(ME);
    // The opener's own manager outranks the record's.
    expect(initialForm({ meId: ME, today: TODAY, preset: { kind: 'purchase', target: { id: 'PO-1', payerId: TIM }, managerId: ME } })).toMatchObject({ managerId: ME, managerTouched: true });

    const f = initialForm({ meId: ME, today: TODAY, preset: { kind: 'purchase' } });
    expect(pickTarget(f, { id: 'PO-1', payerId: TIM }).managerId).toBe(TIM);
    expect(pickTarget(f, { id: 'PO-1' }).managerId).toBe(ME);
    expect(pickTarget({ ...f, managerTouched: true }, { id: 'PO-1', payerId: TIM }).managerId).toBe(ME);
  });

  it('takes no paid-out entry for a PO the Business Account paid', () => {
    const company = { id: 'PO-1', payerBusiness: true };
    const out = { kind: 'purchase' as const, direction: 'out' as const, managerId: ME };
    expect(payerLock({ ...out, target: company })).toBe(true);
    expect(payerLock({ ...out, target: { id: 'PO-1', payerId: ME } })).toBe(false);
    expect(payerLock({ ...out, target: null })).toBe(false);
    // A refund or a clawback is the book's money.
    expect(payerLock({ ...out, direction: 'in', target: company })).toBe(false);
    // The recorder stays the payer on the form; the request is refused before amount or record.
    const f = pickTarget(initialForm({ meId: ME, today: TODAY, preset: { kind: 'purchase' } }), company);
    expect(f.managerId).toBe(ME);
    expect(toRequestBody({ ...f, amount: '5' })).toEqual({ error: 'acctPaidFromBusiness' });
    expect(toRequestBody({ ...f, amount: '' })).toEqual({ error: 'acctPaidFromBusiness' });
  });

  it('keeps an entry restored on such a PO editable while its record and payer stay', () => {
    const TIM = '22222222-2222-2222-2222-222222222222';
    const entry = {
      kind: 'purchase', direction: 'out', target: { type: 'po', id: 'PO-1' }, manager: { id: TIM, name: 'Tim' },
    } as AcctEntry;
    const same = { kind: 'purchase' as const, direction: 'out' as const, managerId: TIM, target: { id: 'PO-1', payerBusiness: true } };
    expect(payerLock(same, entry)).toBe(false);
    expect(payerLock({ ...same, managerId: ME }, entry)).toBe(true);
    expect(payerLock({ ...same, target: { id: 'PO-2', payerBusiness: true } }, entry)).toBe(true);
    expect(payerLock({ ...same, kind: 'commission' }, entry)).toBe(true);
    // Lifted by putting the entry's own payer back, so the select stays open for it.
    expect(payerLock({ ...same, managerId: entry.manager.id }, entry)).toBe(false);
  });

  it('turns into a request, or names what is missing', () => {
    const f = initialForm({ meId: ME, today: TODAY, preset: { kind: 'purchase' } });
    expect(toRequestBody(f)).toEqual({ error: 'acctErrAmount' });
    expect(toRequestBody({ ...f, amount: '12.345' })).toEqual({ error: 'acctErrTarget' });
    expect(toRequestBody({ ...f, amount: '12.345' }, { orphan: true })).toMatchObject({ body: { targetId: null } });
    const ok = toRequestBody(pickTarget({ ...f, amount: '12.345', amountSource: 'manual', note: '  ' }, { id: 'PO-1' }));
    expect(ok).toEqual({
      body: {
        direction: 'out', kind: 'purchase', amount: 12.35, currency: 'CNY', fxRate: null, method: 'bank',
        occurredOn: TODAY, managerId: ME, targetId: 'PO-1', counterparty: null, note: null,
        feeType: null, feeName: null,
      },
    });
    // The form no longer asks for a reference: an edit leaves one already on
    // the entry alone, since PATCH only touches the keys it is sent.
    const old = {
      id: 'AC-1', direction: 'out', kind: 'other', amount: 5, currency: 'CNY', fxRate: null, method: 'cash',
      occurredOn: TODAY, manager: { id: ME, name: 'Me' }, target: null,
      counterparty: null, reference: 'TX-9', note: null,
    } as AcctEntry;
    const edited = toRequestBody(initialForm({ meId: ME, today: TODAY, entry: old }), { entry: old });
    expect(edited).toMatchObject({ body: { amount: 5, method: 'cash' } });
    expect(edited).not.toHaveProperty('body.reference');
    expect(toRequestBody({ ...f, kind: 'other', amount: '5', currency: 'USD', fxRate: '700' })).toEqual({ error: 'acctErrRate' });
    // An Other entry never sends a record, whatever was picked before.
    expect(toRequestBody({ ...f, kind: 'other', amount: '5', target: { id: 'PO-1' } })).toMatchObject({ body: { targetId: null } });
  });

  it('suggests PO cost, commission and sale figures in their native currency or at a known rate', () => {
    for (const kind of ['purchase', 'commission', 'sale'] as const) {
      const f = pickTarget(initialForm({ meId: ME, today: TODAY, preset: { kind } }),
        { id: kind === 'sale' ? 'SO-1' : 'PO-1', amount: 125, currency: 'USD' });
      expect(f.currency).toBe('USD');
      expect(orderAmount(f, null)).toBe(125);
      expect(orderAmount({ ...f, currency: 'CNY' }, 6.7)).toBe(837.5);
      expect(orderAmount({ ...f, currency: 'CNY' }, null)).toBeNull();
      expect(orderAmount({ ...f, currency: 'CNY', fxRate: '7' }, 6.7)).toBe(875);
    }
    const f = initialForm({ meId: ME, today: TODAY, preset: { kind: 'sale', amount: 80,
      target: { id: 'SO-1', amount: 100, currency: 'CNY' } } });
    expect(f.amountSource).toBe('order');
    expect(orderAmount(f, 7)).toBe(80);
    expect(convertAmount(700, 'CNY', 'USD', 7)).toBe(100);
    expect(convertAmount(50, 'USD', 'CNY', 0)).toBeNull();
  });

  it('keeps a manual or receipt amount when the linked order changes', () => {
    const f = initialForm({ meId: ME, today: TODAY });
    const target = { id: 'PO-1', amount: 100, currency: 'USD' as const };
    expect(pickTarget({ ...f, amount: '42', amountSource: 'manual' }, target)).toMatchObject({ amount: '42', currency: 'CNY' });
    expect(pickTarget({ ...f, amount: '42', amountSource: 'receipt' }, target)).toMatchObject({ amount: '42', currency: 'CNY' });
    expect(pickTarget({ ...f, amount: '42' }, target)).toMatchObject({ amount: '100.00', currency: 'USD' });
  });

  it('previews what dollars come to in the book', () => {
    const f = { ...initialForm({ meId: ME, today: TODAY }), amount: '100', currency: 'USD' as const };
    expect(previewCny(f, 7.2)).toBe(720);
    expect(previewCny({ ...f, fxRate: '7.1' }, 7.2)).toBe(710);
    expect(previewCny({ ...f, currency: 'CNY' }, null)).toBe(100);
    expect(previewCny({ ...f, amount: '' }, 7.2)).toBeNull();
  });
});

describe('book formatting', () => {
  it('splits a figure into whole yuan and fen', () => {
    expect(splitYuan(154500, 'en-US')).toEqual({ sign: '', whole: '154,500', fraction: '.00' });
    expect(splitYuan(-12.5, 'zh-CN')).toEqual({ sign: '−', whole: '12', fraction: '.50' });
    expect(splitYuan(-0.001, 'en-US').sign).toBe('');
    expect(fmtCny(1234.5, 'en-US')).toBe('¥1,234.50');
    expect(fmtSignedCny(-20, 'en-US')).toBe('−¥20.00');
    expect(fmtSignedCny(20, 'en-US')).toBe('+¥20.00');
  });

  it('prints a day once', () => {
    expect(markDayStarts([{ occurredOn: '2026-10-21' }, { occurredOn: '2026-10-21' }, { occurredOn: '2026-10-20' }]))
      .toEqual([true, false, true]);
  });

  it('resolves the phone\'s periods', () => {
    expect(phonePeriod('month', TODAY)).toEqual({ from: '2026-10-01', to: TODAY });
    expect(phonePeriod('lastMonth', TODAY)).toEqual({ from: '2026-09-01', to: '2026-09-30' });
    expect(phonePeriod('lastMonth', '2026-03-31')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(phonePeriod('30d', TODAY)).toEqual({ from: '2026-09-22', to: TODAY });
    expect(phonePeriod('year', TODAY)).toEqual({ from: '2026-01-01', to: TODAY });
  });
});

describe('the book\'s built labels', () => {
  it('names every kind, method, direction and phone period in both languages', async () => {
    const { I18N } = await import('./i18n');
    const zh = (await import('./i18n.zh')).default;
    const {
      ACCOUNTING_KINDS, ACCOUNTING_METHODS, ACCOUNTING_DIRECTIONS, ACCOUNTING_REVIEW_STATES, ACCOUNTING_REVIEW_TABS,
      SELL_ORDER_FEE_TYPES,
    } = await import('@recycle-erp/shared');
    const { PHONE_PERIODS } = await import('./accounting');
    const keys = [
      ...ACCOUNTING_KINDS.map(k => 'acctKind_' + k),
      ...SELL_ORDER_FEE_TYPES.map(k => 'feeType_' + k),
      ...ACCOUNTING_METHODS.map(m => 'acctMethod_' + m),
      ...ACCOUNTING_DIRECTIONS.map(d => 'acctDir_' + d),
      ...PHONE_PERIODS.map(p => 'acctPhPeriod_' + p),
      ...ACCOUNTING_REVIEW_STATES.map(s => 'acctReviewState_' + s),
      ...ACCOUNTING_REVIEW_TABS.flatMap(tab => ['acctRmTab_' + tab, 'acctRmEmpty_' + tab, 'acctRmEmptyHint_' + tab]),
    ];
    expect(keys.filter(k => !(k in I18N.en!))).toEqual([]);
    expect(keys.filter(k => !(k in zh))).toEqual([]);
  });
});

describe('owedOnSale', () => {
  it('counts what was booked on the order, not its cases\' refunds', () => {
    const received = { kind: 'sale' as const, direction: 'in' as const, amountCny: 10_000 };
    const refund = { kind: 'after_sales' as const, direction: 'out' as const, amountCny: 1_000 };
    expect(owedOnSale(10_000, [received, refund])).toBe(0);
    expect(owedOnSale(10_000, [{ ...received, amountCny: 6_000 }, refund])).toBe(4_000);
    expect(owedOnSale(10_000, [])).toBe(10_000);
  });
});

describe('reviewActions', () => {
  const ALEX = 'alex', SOFIA = 'sofia';
  const review = (over: Partial<AcctReview>): AcctReview => ({
    state: 'open', version: 'v', author: { id: ALEX, name: 'Alex' }, by: null, at: null, clearedAt: null, query: null, ...over,
  });
  const entry = (r: AcctReview | null, manager = ALEX) => ({ review: r, manager: { id: manager, name: '' } });

  it('never lets the author sign off their own version', () => {
    expect(reviewActions(entry(review({})), ALEX)).toMatchObject({ review: false, query: false, own: true });
    expect(reviewActions(entry(review({})), SOFIA)).toMatchObject({ review: true, query: true, own: false });
    expect(reviewActions(entry(review({ state: 'changed' })), SOFIA)).toMatchObject({ review: true });
  });

  it('lets only the reviewer withdraw, and offers nothing on a voided entry', () => {
    const done = review({ state: 'reviewed', by: { id: SOFIA, name: 'Sofia' } });
    expect(reviewActions(entry(done), SOFIA)).toMatchObject({ withdraw: true, review: false, own: false });
    expect(reviewActions(entry(done), ALEX)).toMatchObject({ withdraw: false, own: false });
    expect(Object.values(reviewActions(entry(null), SOFIA)).some(Boolean)).toBe(false);
  });

  it('sends a question to the author, or with none to the manager whose money it was', () => {
    const asked = review({
      state: 'queried',
      query: { by: { id: SOFIA, name: 'Sofia' }, text: '?', at: '', to: { id: ALEX, name: 'Alex' }, answer: null },
    });
    expect(reviewActions(entry(asked), ALEX)).toMatchObject({ answer: true, withdrawQuery: false });
    expect(reviewActions(entry(asked), SOFIA)).toMatchObject({ answer: false, withdrawQuery: true, review: true });
    // A backfilled entry of Sofia's own money: she reviews it, but has nobody to ask.
    expect(reviewActions(entry(review({ author: null }), SOFIA), SOFIA)).toMatchObject({ review: true, query: false });
  });
});

describe('formMismatch', () => {
  const PO = { id: 'PO-1', amount: 100, currency: 'USD' as const, recordedCny: 0 };
  const form = (over: Record<string, unknown>) => ({
    ...pickTarget(applyKind(initialForm({ meId: ME, today: TODAY }), 'purchase'), PO), amountSource: 'manual' as const, currency: 'CNY' as const, ...over,
  });

  it('weighs the book total after this entry against the record, at 2%', () => {
    expect(formMismatch(form({ amount: '700' }), 7)).toBeNull();
    expect(formMismatch(form({ amount: '685' }), 7)).toMatchObject({ figureCny: 700, recordedCny: 685 });
    // Half already booked: the second half balances it.
    expect(formMismatch(form({ amount: '350', target: { ...PO, recordedCny: 350 } }), 7)).toBeNull();
    // A dollar entry at its own rate.
    expect(formMismatch(form({ amount: '100', currency: 'USD', fxRate: '7.5' }), 7)).toMatchObject({ recordedCny: 750 });
    expect(formMismatch(form({ amount: '' }), 7)).toBeNull();
    expect(formMismatch(form({ target: { id: 'PO-1' }, amount: '5' }), 7)).toBeNull();
  });

  it("takes an edited entry's old figure out of the book first", () => {
    const entry = { kind: 'purchase' as const, direction: 'out' as const, amountCny: 600, target: { type: 'po' as const, id: 'PO-1' }, voided: null };
    const f = form({ amount: '700', target: { ...PO, recordedCny: 600 } });
    expect(formMismatch(f, 7, entry)).toBeNull();
    expect(formMismatch(f, 7)).toMatchObject({ recordedCny: 1300 });
  });

  it('reads a sale as money received', () => {
    const f = pickTarget(applyKind(initialForm({ meId: ME, today: TODAY }), 'sale'), { id: 'SO-1', amount: 1000, currency: 'CNY', recordedCny: 0 });
    expect(formMismatch({ ...f, amount: '1000' }, 7)).toBeNull();
    expect(formMismatch({ ...f, amount: '1000', direction: 'out' }, 7)).toMatchObject({ recordedCny: -1000 });
  });
});

describe('a fee on a sell order', () => {
  const so = { id: 'SO-1', party: 'Buyer', amount: null, currency: 'USD' as const, recordedCny: 0 };
  const fresh = () => initialForm({ meId: 'm', today: '2026-10-22', preset: { kind: 'fee', target: so } });

  it('starts as money paid, without the customer as payee or the order total as amount', () => {
    expect(fresh()).toMatchObject({ direction: 'out', amount: '', counterparty: '', feeType: 'shipping', targetLocked: true });
    const picked = pickTarget(applyKind(initialForm({ meId: 'm', today: '2026-10-22' }), 'fee'), so);
    expect(picked).toMatchObject({ amount: '', currency: 'CNY', counterparty: '' });
  });

  it('asks an Other fee for a name, and sends no fee on another kind', () => {
    const f = { ...fresh(), amount: '71', feeType: 'other' as const };
    expect(toRequestBody(f)).toEqual({ error: 'acctErrFeeName' });
    expect(toRequestBody({ ...f, feeName: ' Storage ' })).toMatchObject({ body: { kind: 'fee', targetId: 'SO-1', feeType: 'other', feeName: 'Storage' } });
    expect(toRequestBody({ ...f, feeName: 'Storage', feeType: 'packing' })).toMatchObject({ body: { feeType: 'packing', feeName: null } });
    expect(toRequestBody({ ...f, kind: 'other' })).toMatchObject({ body: { feeType: null, feeName: null } });
  });

  it('shows the dollars the order will read', () => {
    expect(previewFeeUsd({ ...fresh(), amount: '71' }, 7.1)).toBe(10);
    expect(previewFeeUsd({ ...fresh(), amount: '71' }, null)).toBeNull();
    expect(previewFeeUsd({ ...fresh(), amount: '71', currency: 'USD' }, 7.1)).toBeNull();
  });
});
