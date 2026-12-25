import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type {
  WechatRamDdr, WechatRamPopular, WechatRamPrice, WechatRamTrend, WechatRamWord, WechatSide,
} from '@recycle-erp/shared';
import { Icon } from '../../components/Icon';
import { Skeleton } from '../../components/Skeleton';
import { nextSort, SortTh, type SortState } from '../../components/SortTh';
import { ApiError } from '../../lib/api';
import { handleFetchError } from '../../lib/errorToast';
import { useT } from '../../lib/i18n';
import { hrefFor, onLinkClick, readPath } from '../../lib/route';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { BUCKET_TAX_KEY, fmtPrice, wechatApi } from '../../lib/wechatMarket';
import { cloudWords, sortWords, type CloudMeasure, type CloudWord } from '../../lib/wechatPopular';

// ─── Monitors ▸ WeChat ▸ Popular ──────────────────────────────────────────────
// The past 30 days' RAM by how many different traders posted it, one
// generation at a time: a word cloud in brand blocks, or the same words as a
// table, each with its traders per day.

const DDRS: readonly WechatRamDdr[] = ['DDR5', 'DDR4'];
const MEASURES: readonly { by: CloudMeasure; key: string }[] = [
  { by: 'traders', key: 'wxColTraders' }, { by: 'buyers', key: 'wxActBuyers' }, { by: 'sellers', key: 'wxActSellers' },
];

type T = ReturnType<typeof useT>['t'];

const wordName = (w: WechatRamWord) => `${w.code} ${w.capacityGb}G`;
// Server is the usual case, so only PC and a form nobody stated are marked.
const formMark = (w: WechatRamWord, t: T) =>
  (w.detail === 'noForm' ? t('wxPopNoForm') : w.form === 'pc' ? t('wxFormPc') : null);
const wordSpec = (w: WechatRamWord, t: T) =>
  (w.detail === 'partial' ? t('wxPopPartial') : [w.speed, w.rank, formMark(w, t)].filter(Boolean).join(' · '));
const brandName = (w: Pick<WechatRamWord, 'brand'>, t: T) => w.brand ?? t('wxPopNoBrand');
const TREND: Record<WechatRamTrend, { icon: 'arrowUp' | 'arrowDown' | 'minus'; key: string }> = {
  up: { icon: 'arrowUp', key: 'wxPopTrendUp' },
  down: { icon: 'arrowDown', key: 'wxPopTrendDown' },
  flat: { icon: 'minus', key: 'wxPopTrendFlat' },
};
const fmtShort = (date: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(new Date(`${date}T00:00:00Z`));

export function PopularTab({ date, ddr, onDdr }: {
  date: string | null;
  ddr: WechatRamDdr;
  onDdr: (ddr: WechatRamDdr) => void;
}) {
  const { t, locale } = useT();
  const [data, setData] = useState<WechatRamPopular | null>(null);
  const [failed, setFailed] = useState<'noReport' | 'error' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [by, setBy] = useState<CloudMeasure>('traders');
  const [view, setView] = useState<'cloud' | 'list'>('cloud');

  useEffect(() => {
    if (!date) return;
    let alive = true;
    setData(null);
    setFailed(null);
    wechatApi.popular(date, ddr)
      .then(d => { if (alive) setData(d); })
      .catch(err => {
        if (!alive) return;
        const noReport = err instanceof ApiError && (err.status === 404 || err.status === 400);
        setFailed(noReport ? 'noReport' : 'error');
        if (!noReport) handleFetchError(err);
      });
    return () => { alive = false; };
  }, [date, ddr, attempt]);

  const ready = data?.ready ? data : null;
  const blocks = useMemo(() => cloudWords(ready?.words ?? [], by), [ready, by]);
  const shown = blocks.reduce((n, b) => n + b.words.length, 0);
  const href = (d: WechatRamDdr) => `${readPath()}?view=popular&ddr=${d.toLowerCase()}`;

  let body;
  if (failed === 'noReport') {
    body = <Note icon="info" title={t('wxDayMissing', { date: date ?? '' })} />;
  } else if (failed) {
    body = (
      <Note icon="alert" title={t('wxPopFailed')}>
        <button type="button" className="btn sm" onClick={() => setAttempt(n => n + 1)}>{t('wxPopRetry')}</button>
      </Note>
    );
  } else if (!data) {
    body = <div className="wx-pop-body"><Skeleton width="100%" height={320} /></div>;
  } else if (!data.ready) {
    body = <Note icon="clock" title={t('wxPopNotReady')} text={t('wxPopNotReadyBody')} />;
  } else if (data.words.length === 0) {
    body = <Note icon="chats" title={t('wxPopNone', { ddr })} text={t('wxPopNoneBody', { ddr })} />;
  } else if (view === 'list') {
    body = <WordList words={data.words} locale={locale} />;
  } else if (shown === 0) {
    body = <Note icon="info" title={t('wxPopTooFew')} text={t('wxPopTooFewBody')} />;
  } else {
    body = <Cloud blocks={blocks} locale={locale} />;
  }

  const notes = ready && [
    view === 'cloud' && shown > 0 && shown < ready.words.length
      && t('wxPopShown', { shown, total: ready.words.length }),
    ready.coverage.groups > 0
      && t('wxPopCoverage', { priced: ready.coverage.priced, groups: ready.coverage.groups, ddr }),
    ready.unplaced > 0 && t('wxPopUnplaced', { n: ready.unplaced }),
    ready.words.length > 0 && t('wxPopPriceRule'),
  ].filter((x): x is string => !!x);

  return (
    <section className="card wx-pop" aria-label={t('wxPopTitle')}>
      <div className="card-head">
        <div>
          <h2 className="card-title">{t('wxPopTitle')}</h2>
          <span className="card-sub">
            {data && t('wxPopRange', { from: fmtShort(data.from, locale), to: fmtShort(data.date, locale) })}
            {' '}{t(view === 'cloud' ? 'wxPopSub' : 'wxPopSubList')}
          </span>
        </div>
        {view === 'cloud' && shown > 0 && (
          <span className="wx-flow-legend">
            <span><i className="wx-dot wx-buy" />{t('wxPopBuy')}</span>
            <span><i className="wx-dot wx-pop-even" />{t('wxPopEven')}</span>
            <span><i className="wx-dot wx-sell" />{t('wxPopSell')}</span>
          </span>
        )}
      </div>
      <div className="fp-toolbar wx-board-by">
        <nav className="seg" aria-label={t('wxColGeneration')}>
          {DDRS.map(d => (
            <a key={d} className={d === ddr ? 'active' : ''} href={hrefFor(href(d))}
              aria-current={d === ddr ? 'page' : undefined} onClick={onLinkClick(href(d), () => onDdr(d))}>{d}</a>
          ))}
        </nav>
        {view === 'cloud' && (
          <div className="wx-pop-by">
            <span>{t('wxPopSizeBy')}</span>
            <div className="seg" role="group" aria-label={t('wxPopSizeBy')}>
              {MEASURES.map(m => (
                <button key={m.by} type="button" className={m.by === by ? 'active' : ''} aria-pressed={m.by === by}
                  onClick={() => setBy(m.by)}>{t(m.key)}</button>
              ))}
            </div>
          </div>
        )}
        <div className="seg wx-pop-view" role="group" aria-label={t('wxPopView')}>
          {(['cloud', 'list'] as const).map(v => (
            <button key={v} type="button" className={v === view ? 'active' : ''} aria-pressed={v === view}
              onClick={() => setView(v)}>{t(v === 'cloud' ? 'wxPopCloud' : 'wxPopList')}</button>
          ))}
        </div>
      </div>
      {body}
      {notes && notes.length > 0 && (
        <div className="fp-table-foot wx-foot wx-pop-foot">{notes.map(n => <span key={n}>{n}</span>)}</div>
      )}
    </section>
  );
}

function Note({ icon, title, text, children }: {
  icon: 'alert' | 'clock' | 'chats' | 'info';
  title: string;
  text?: string;
  children?: ReactNode;
}) {
  return (
    <div className="wx-pop-body wx-empty" role="status">
      <Icon name={icon} size={18} />
      <div><b>{title}</b>{text && <p>{text}</p>}</div>
      {children}
    </div>
  );
}

// ── The cloud ─────────────────────────────────────────────────────────────────

/** The word whose card is open, and which way the card opens to stay on screen. */
type Open = { key: string; up: boolean; left: boolean };

function Cloud({ blocks, locale }: { blocks: ReturnType<typeof cloudWords>; locale: string }) {
  const { t } = useT();
  const wrap = useRef<HTMLDivElement>(null);
  const cardId = useId();
  const [hover, setHover] = useState<Open | null>(null);
  const [pinned, setPinned] = useState<Open | null>(null);
  const open = pinned ?? hover;
  const close = () => { setPinned(null); setHover(null); };
  useEscapeKey(close, open !== null);
  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.wx-word-cell')) setPinned(null);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [pinned]);

  const place = (key: string, el: HTMLElement): Open => {
    const word = el.getBoundingClientRect();
    const area = wrap.current!.getBoundingClientRect();
    return {
      key,
      up: word.top + word.height / 2 > window.innerHeight / 2,
      left: word.left + word.width / 2 > area.left + area.width / 2,
    };
  };
  const pin = (key: string) => (e: MouseEvent<HTMLButtonElement>) => {
    if (pinned?.key === key) close();
    else setPinned(place(key, e.currentTarget));
  };

  return (
    <div className="wx-pop-body wx-cloud" ref={wrap}>
      {blocks.map(b => (
        <section key={b.brand ?? ''} className="wx-cloud-block" aria-label={brandName(b, t)}>
          <h3>{brandName(b, t)}</h3>
          <ul>
            {b.words.map(w => {
              const isOpen = open?.key === w.key;
              return (
                <li key={w.key} className="wx-word-cell">
                  <button type="button" className={`wx-word is-${w.lean}${isOpen ? ' is-open' : ''}`}
                    aria-pressed={pinned?.key === w.key} aria-describedby={isOpen ? cardId : undefined}
                    aria-label={t('wxPopWordAria', {
                      word: `${brandName(w, t)} ${wordName(w)}, ${wordSpec(w, t)}`, traders: w.traders, buyers: w.buyers, sellers: w.sellers,
                    })}
                    onPointerEnter={e => setHover(place(w.key, e.currentTarget))} onPointerLeave={() => setHover(null)}
                    onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setHover(place(w.key, e.currentTarget)); }}
                    onBlur={() => setHover(null)} onClick={pin(w.key)}>
                    <b style={{ fontSize: w.size }}>{wordName(w)}</b>
                    <small>{wordSpec(w, t)}</small>
                  </button>
                  {isOpen && <WordCard id={cardId} word={w} open={open} locale={locale} />}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function WordCard({ id, word: w, open, locale }: { id: string; word: CloudWord; open: Open; locale: string }) {
  const { t } = useT();
  return (
    <div id={id} role="tooltip" className={`wx-word-card${open.up ? ' is-up' : ''}${open.left ? ' is-left' : ''}`}>
      <div className="wx-word-card-title">
        <b>{brandName(w, t)} {wordName(w)}</b>
        <span>{wordSpec(w, t)}</span>
      </div>
      <dl>
        <dt>{t('wxColTraders')}</dt><dd>{w.traders}</dd>
        <dt><i className="wx-dot wx-buy" />{t('wxActBuyers')}</dt><dd>{w.buyers}</dd>
        <dt><i className="wx-dot wx-sell" />{t('wxActSellers')}</dt><dd>{w.sellers}</dd>
        {w.detail !== 'partial' && <>
          <dt>{t('wxBid')}</dt><dd><Price price={w.bid} side="buy" locale={locale} /></dd>
          <dt>{t('wxAsk')}</dt><dd><Price price={w.ask} side="sell" locale={locale} /></dd>
        </>}
      </dl>
      <div className="wx-word-card-trend">
        <span>{t('wxPopDaily')}</span>
        <TrendMark trend={w.trend} />
      </div>
      <TrendBars daily={w.daily} />
    </div>
  );
}

function Price({ price, side, locale }: { price: WechatRamPrice | null; side: WechatSide; locale: string }) {
  const { t } = useT();
  if (!price) return <span className="fp-muted">—</span>;
  const tax = BUCKET_TAX_KEY[price.bucket];
  return (
    <span className={`wx-price wx-${side}`}>
      <b>{fmtPrice(price.median, price.bucket, locale)}</b>{tax && <em>{t(tax)}</em>}
    </span>
  );
}

// ── The trend ─────────────────────────────────────────────────────────────────

function TrendMark({ trend }: { trend: WechatRamTrend }) {
  const { t } = useT();
  const m = TREND[trend];
  return (
    <span className={`wx-trend is-${trend}`} title={t('wxPopTrendHint')}>
      <Icon name={m.icon} size={12} />{t(m.key)}
    </span>
  );
}

/** Traders per day, oldest first; a day with no report is a gap, not a zero. */
function TrendBars({ daily }: { daily: (number | null)[] }) {
  const most = Math.max(1, ...daily.map(n => n ?? 0));
  const w = 4, gap = 1, h = 24;
  return (
    <svg className="wx-trend-bars" width={daily.length * (w + gap) - gap} height={h} aria-hidden="true">
      {daily.map((n, i) => n == null
        ? <rect key={i} x={i * (w + gap)} y={h - 1} width={w} height={1} className="is-gap" />
        : <rect key={i} x={i * (w + gap)} y={h - Math.max(1, (n / most) * h)} width={w} height={Math.max(1, (n / most) * h)}
          className={n ? undefined : 'is-zero'} />)}
    </svg>
  );
}

// ── The list ──────────────────────────────────────────────────────────────────

function WordList({ words, locale }: { words: WechatRamWord[]; locale: string }) {
  const { t } = useT();
  const [sort, setSort] = useState<SortState>({ col: '', dir: null });
  const rows = useMemo(() => sortWords(words, sort), [words, sort]);
  const onSort = (col: string) => setSort(s => nextSort(s, col));
  return (
    <div className="fp-table-wrap">
      <table className="fp-table wx-table">
        <thead>
          <tr>
            <SortTh col="module" sort={sort} onSort={onSort}>{t('wxColModule')}</SortTh>
            <SortTh col="brand" sort={sort} onSort={onSort}>{t('wxColBrand')}</SortTh>
            <SortTh col="speed" sort={sort} onSort={onSort} className="wx-num">{t('wxFacetSpeed')}</SortTh>
            <SortTh col="rank" sort={sort} onSort={onSort}>{t('wxFacetRank')}</SortTh>
            <SortTh col="traders" sort={sort} onSort={onSort} className="wx-num">{t('wxColTraders')}</SortTh>
            <SortTh col="buyers" sort={sort} onSort={onSort} className="wx-num">{t('wxActBuyers')}</SortTh>
            <SortTh col="sellers" sort={sort} onSort={onSort} className="wx-num">{t('wxActSellers')}</SortTh>
            <SortTh col="trend" sort={sort} onSort={onSort} title={t('wxPopTrendHint')}>{t('wxPopTrend')}</SortTh>
            <SortTh col="bid" sort={sort} onSort={onSort} className="wx-num" title={t('wxPopPriceSort')}>{t('wxColBid')}</SortTh>
            <SortTh col="ask" sort={sort} onSort={onSort} className="wx-num" title={t('wxPopPriceSort')}>{t('wxColAsk')}</SortTh>
          </tr>
        </thead>
        <tbody>
          {rows.map(w => (
            <tr key={w.key}>
              <td>
                <span className="wx-line"><b>{wordName(w)}</b>{formMark(w, t) && <span className="chip muted">{formMark(w, t)}</span>}</span>
              </td>
              <td className={w.brand ? undefined : 'fp-muted'}>{brandName(w, t)}</td>
              {w.detail !== 'partial' ? <>
                <td className="wx-num">{w.speed}</td>
                <td>{w.rank}</td>
              </> : <td colSpan={2} className="fp-muted wx-pop-partial">{t('wxPopPartial')}</td>}
              <td className="wx-num">{w.traders}</td>
              <td className="wx-num">{w.buyers}</td>
              <td className="wx-num">{w.sellers}</td>
              <td><span className="wx-trend-cell"><TrendBars daily={w.daily} /><TrendMark trend={w.trend} /></span></td>
              <td className="wx-num"><Price price={w.bid} side="buy" locale={locale} /></td>
              <td className="wx-num"><Price price={w.ask} side="sell" locale={locale} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
