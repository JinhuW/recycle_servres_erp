import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../../components/Icon';
import { ImageLightbox } from '../../../components/ImageLightbox';
import { api } from '../../../lib/api';
import { showWarnToast } from '../../../lib/errorToast';
import { fmtUSD } from '../../../lib/format';
import { scanErrorMessage } from '../../../lib/scanError';
import { AI_CONFIDENCE_FLOOR, AI_UNREADABLE_FLOOR } from '../../../lib/status';
import type { Category, ScanResponse } from '../../../lib/types';
import { brandConfirmPending, lineQtyInputId, scanToLinePatch, type Line } from './line';
import type { EditLine } from './editLine';
import { BrandConfirmDialog } from '../../../components/BrandConfirmDialog';
import { SerialChipsField } from '../../../components/SerialChipsField';
import { RAM_BRANDS } from '../../../lib/catalog';
import { useT } from '../../../lib/i18n';
import { usePreference } from '../../../lib/preferences';
import { DeskCamera } from './DeskCamera';
import { RamFields, SsdFields, HddFields, OtherFields } from './LineFields';
import { switchLineCategory, clearedBySwitch, SPEC_FIELD_LABEL_KEY } from '../../../lib/lineCategorySwitch';
import { LinePhotoStrip, type PendingPhoto } from '../../../components/LinePhotoStrip';
import { linePhotos, type LinePhoto } from '../../../lib/linePhotos';
import { MarketAssist } from '../../../components/MarketAssist';
import { type ResolvedMarketValue } from '../../../lib/useMarketLookup';
import { addableCategories, aiCaptureEnabled, categoryTone } from '../../../lib/lookups';
import { parseSerials } from '../../../components/SerialNumbers';
import { useChipFill } from '../../../lib/useChipFill';
import { RamPartMismatchDialog, ScanPartNotice, useRamPartFill } from '../../../components/RamPartCheck';
import { partQuestionKey, partQuestionPending } from '../../../lib/ramPartQuestion';
import { cascadePatch } from '@recycle-erp/shared';

// ─── LineDrawer ──────────────────────────────────────────────────────────────
// When `editing` is true (e.g. used by DesktopEditOrder), the pricing grid
// grows a 4th column for sell-price and a Revenue/Profit/Margin summary
// appears underneath — matching design/dashboard.jsx#EditOrderPage which
// passes `editing={true}` to the shared OrderForm.
export function LineDrawer({
  line, idx, newNo, onChange, onClose, onRemove, canRemove, editing = false,
  onConfirmLine, onConfirmError, duplicateOnLines, readOnly = false, readOnlyNote,
  sellPriceEditable = false, onSavePrice, photoCtx, market, missingFields, missingKeys,
}: {
  line: Line | EditLine;
  idx: number;
  onChange: (patch: Partial<Line>) => void;
  onClose: () => void;
  onRemove: () => void;
  canRemove: boolean;
  editing?: boolean;
  onConfirmLine?: () => Promise<void>;
  onConfirmError?: (msg: string) => void;
  // The other lines sharing this line's part #, named as lineRef names them.
  duplicateOnLines?: string[];
  // The row's "new n" while it has no #, as the table numbers it.
  newNo?: number | null;
  // Locked order (Done, or a purchaser past their stage): the drawer still
  // opens so the line's full spec stays lookup-able, but nothing can change.
  readOnly?: boolean;
  // Why this one line is view-only when the order itself is not closed (a
  // product held for a shipped sell order); the banner says it instead.
  readOnlyNote?: string;
  // Sell price stays live inside a readOnly drawer (a manager at Ready to Pay).
  sellPriceEditable?: boolean;
  // Writes that price from the drawer itself, resolving true once it landed;
  // a refusal is the caller's to report. Without it the page's own Save
  // carries the price (the PO page); Review mode has no such Save.
  onSavePrice?: () => Promise<boolean>;
  // Recorded market value for this line's part number, if the parent looked
  // one up. Optional so surfaces that don't fetch it still render.
  market?: ResolvedMarketValue | null;
  // Localized "Brand, Capacity, …" list of required fields still blank. Shown
  // above Confirm while the line is being filled, so the gap is named where
  // it can be closed rather than on the submit bar three sections away.
  missingFields?: string | null;
  // The same gaps by label key, marked on their fields once Confirm has
  // been tried: before that a fresh line would open all in warning colour.
  missingKeys?: readonly string[];
  // Where this line's photos live. `lineId` is null until the line is
  // persisted; while it is, the parent buffers picked files in `pending` and
  // uploads them once the id exists — the same deferral the order-level
  // evidence uses. Both callers do that, so the "+" never eats a file.
  photoCtx?: {
    orderId: string | null;
    lineId: string | null;
    pending: PendingPhoto[];
    onAddFiles: (files: FileList | null) => void;
    onRemovePending: (p: PendingPhoto) => void;
    onRemoveSaved: (photo: LinePhoto) => void;
    busy?: boolean;
  };
}) {
  const { lang, t, locale } = useT();
  const [confirming, setConfirming] = useState(false);
  // The toast is centred and this panel is anchored right, so below ~1520px
  // they overlap. Marking the document lets the stylesheet move the toast only
  // while there is something for it to land on.
  useEffect(() => {
    document.body.classList.add('has-drawer');
    return () => document.body.classList.remove('has-drawer');
  }, []);
  const cat = line.category;
  // Pre-switch snapshot for the undo, held only until the next switch or save.
  const [undo, setUndo] = useState<{ line: Line; cleared: string[] } | null>(null);
  // The category was already chosen by the button that created this line, so
  // the switch stays out of the way until someone says they filed it wrong.
  const [catOpen, setCatOpen] = useState(false);
  // Every spec edit — a pick or a scan — goes through the cascade, so a line
  // never holds a Class its Type rules out. The scan lands after an upload, so
  // it reads the line as it is then, not as it was when the scan began.
  const lineRef = useRef<Line>(line);
  lineRef.current = line;
  const set = useCallback(
    (patch: Partial<Line>) => onChange(cascadePatch<Line>(cat, lineRef.current, patch)),
    [cat, onChange],
  );
  useChipFill(line, { enabled: !readOnly, onFill: chipNumber => set({ chipNumber }) });
  const ramFill = useRamPartFill(line, { enabled: !readOnly, onFill: set });
  // Confirm asks about each disagreement once; keeping the form as entered
  // covers what was shown, so a later edit that adds one asks again. What
  // was kept lives on the line, where Submit and Save read it too.
  const [partDialog, setPartDialog] = useState(false);
  const [lightbox, setLightbox] = useState(false);
  const [thumbBroken, setThumbBroken] = useState(false);
  const scanUrl = line.scanImageUrl ?? null;
  const showThumb =
    editing &&
    !!scanUrl &&
    !scanUrl.startsWith('data:image/placeholder') &&
    !thumbBroken;

  // AI label dropzone — ai_capture categories (RAM, SSD) whose line doesn't
  // already carry a scan. POs raised outside the submit flow (packages →
  // create-PO) enter their lines on the edit page, so the editing variant
  // offers the scan too — but only while the line arrived scanless: one that
  // already had a scan shows the header thumb instead, and re-scanning over it
  // would be a confusing flow. Frozen at mount so a scan performed here
  // doesn't unmount the dropzone (and the confidence notice rendered inside
  // it) the moment it succeeds.
  // readOnly must gate it explicitly: the dropzone is a div, so the disabled
  // fieldset wrapping the form doesn't inert it the way it does real inputs.
  const [hadScanAtMount] = useState(!!scanUrl);
  const showDropzone = aiCaptureEnabled(cat) && !readOnly && (!editing || !hadScanAtMount);
  const sellOutside = readOnly && sellPriceEditable;
  const sellField = (
    <div className="field">
      <label className="label">{t('sellUnit')}</label>
      <input
        className="input mono"
        type="number"
        step="0.01"
        min={0}
        value={line.sellPrice ?? ''}
        onChange={e => set({ sellPrice: e.target.value })}
        placeholder="0.00"
      />
    </div>
  );
  const aiFileInputRef = useRef<HTMLInputElement | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiDragOver, setAiDragOver] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiNotice, setAiNotice] = useState<string | null>(null);
  // Open while the purchaser is being asked to name the brand off the photo.
  const [brandDialog, setBrandDialog] = useState(false);
  const [aiNoticeSeverity, setAiNoticeSeverity] = useState<'info' | 'warn' | 'severe'>('info');
  const [partCheck, setPartCheck] = useState<ScanResponse['partCheck'] | null>(null);
  // Desk scanner (live camera in place of the dropzone). With auto-open on,
  // every scanless line's drawer starts with it live, so a pallet goes stick
  // → fields → Confirm → next line without touching the mouse between sticks.
  // Drawers are keyed per line, so this initial value is read once per line.
  const [deskAuto] = usePreference('scan.deskCamera', false);
  const [camOpen, setCamOpen] = useState(() => showDropzone && deskAuto && !scanUrl);
  // Whether this line's scan came from the camera, so the brand dialog's
  // Retake reopens it rather than the file picker.
  const scannedByCamRef = useRef(false);

  // Single-file scan: the drawer represents one line, so a drop with multiple
  // images takes only the first. The scan response is merged into the current
  // line via onChange(scanToLinePatch(scan)) — only present fields overwrite,
  // anything the model didn't extract leaves the existing value alone.
  // Resolves true when the label was read; the desk camera closes on that and
  // stays open for a retry otherwise.
  const handleAiFile = useCallback(async (files: FileList | File[]): Promise<boolean> => {
    if (aiBusy) return false;
    const file = Array.from(files).find(f => f.type.startsWith('image/'));
    if (!file) {
      if (files.length) setAiError(t('aiOnlyImages'));
      return false;
    }
    setAiBusy(true);
    setAiError(null);
    setAiNotice(null);
    setPartCheck(null);
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      form.append('category', cat);
      const scan = await api.upload<ScanResponse>('/api/scan/label', form);
      ramFill.forgetFills();
      set(scanToLinePatch(scan, cat));
      setPartCheck(scan.partCheck ?? null);
      const conf = scan.confidence ?? 0;
      const noFields = Object.keys(scan.extracted ?? {}).length === 0;
      if (scan.provider === 'stub') {
        setAiNotice(t('stubScanWarn'));
        setAiNoticeSeverity('warn');
      } else if (conf < AI_UNREADABLE_FLOOR || noFields) {
        setAiNotice(t('unreadableLabel'));
        setAiNoticeSeverity('severe');
        return false;
      } else if (conf < AI_CONFIDENCE_FLOOR) {
        setAiNotice(t('lowConfVerify', { pct: Math.round(conf * 100) }));
        setAiNoticeSeverity('warn');
      }
      // A label that contradicts itself keeps the desk camera open, so
      // re-seating the stick is the retake.
      return !scan.partCheck?.conflicts.length;
    } catch (err) {
      setAiError(scanErrorMessage(err, t));
      return false;
    } finally {
      setAiBusy(false);
    }
  }, [aiBusy, cat, set, t]);

  const onCamCapture = useCallback(async (file: File) => {
    scannedByCamRef.current = true;
    if (await handleAiFile([file])) setCamOpen(false);
  }, [handleAiFile]);

  const onAiUpload = () => {
    if (aiBusy) return;
    scannedByCamRef.current = false;
    setAiError(null);
    aiFileInputRef.current?.click();
  };
  const onAiFileChosen: React.ChangeEventHandler<HTMLInputElement> = (e) => {
    const files = e.target.files;
    e.target.value = '';
    if (files && files.length) void handleAiFile(files);
  };
  const onAiKeyDown: React.KeyboardEventHandler<HTMLDivElement> = (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onAiUpload(); }
  };

  const [triedConfirm, setTriedConfirm] = useState(false);
  const missing = useMemo(
    () => new Set(triedConfirm ? missingKeys ?? [] : []),
    [triedConfirm, missingKeys],
  );
  const confirmLine = async (kept: string | null | undefined) => {
    if (line._confirmed) { onClose(); return; }
    // Brand before the gap list: confirming "Other" adds Chip # to what the
    // line owes, so the gaps named below are only final once the brand is
    // settled.
    if (brandConfirmPending(line)) { setBrandDialog(true); return; }
    // Name the gaps here rather than letting the round-trip fail into a
    // dialog: the fields are on screen and the drawer stays open on top of
    // them.
    if (missingFields) {
      setTriedConfirm(true);
      showWarnToast(t('drawerStillNeeded', { fields: missingFields }));
      return;
    }
    // Last, on a complete line: the question is whether its specs are the
    // stick's, which only makes sense once they are all there.
    if (partQuestionPending({ ...line, _partKept: kept })) { setPartDialog(true); return; }
    if (!onConfirmLine) { onClose(); return; }
    setConfirming(true);
    try {
      await onConfirmLine();
      onClose();
    } catch (e) {
      onConfirmError?.(e instanceof Error ? e.message : t('drawerConfirmFailed'));
    } finally {
      setConfirming(false);
    }
  };

  const snCount = parseSerials(line.serialNumber).length;
  const qty = Number(line.qty) || 0;
  const cost = Number(line.unitCost) || 0;
  const sellPrice = line.sellPrice == null || line.sellPrice === '' ? 0 : Number(line.sellPrice);
  const revenue = qty * sellPrice;
  const profit = qty * (sellPrice - cost);
  const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
  const lossy = sellPrice > 0 && sellPrice < cost;

  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.35)', zIndex: 80 }}
      onClick={onClose}
    >
      <div
        style={{
          position: 'absolute', top: 0, right: 0, bottom: 0,
          width: '100%', maxWidth: 620,
          background: 'var(--bg)',
          boxShadow: '-12px 0 40px rgba(15,23,42,0.18)',
          overflowY: 'auto',
          animation: 'drawer-in 0.2s ease-out',
        }}
        onClick={e => e.stopPropagation()}
      >
        <div className="card" style={{ overflow: 'hidden', borderRadius: 0, border: 'none', boxShadow: 'none' }}>
          <div style={{
            display: 'flex', alignItems: 'center', gap: 14,
            padding: '14px 18px', background: 'var(--bg-soft)',
            borderBottom: '1px solid var(--border)',
          }}>
            <div style={{
              width: 28, height: 28, borderRadius: 8,
              background: 'var(--bg-elev)', border: '1px solid var(--border)',
              display: 'grid', placeItems: 'center',
              fontSize: line.no != null ? 13 : 10, fontWeight: 600, color: 'var(--fg-muted)',
              flexShrink: 0, textAlign: 'center', lineHeight: 1.1,
            }}>{line.no ?? (newNo != null ? t('lineNoNewN', { n: newNo }) : t('lineNoNew'))}</div>
            <div style={{
              width: 56, height: 56, borderRadius: 8,
              background: 'var(--bg-elev)', border: '1px solid var(--border)',
              display: 'grid', placeItems: 'center', color: 'var(--fg-subtle)',
              flexShrink: 0,
            }}>
              <Icon name={cat === 'RAM' ? 'chip' : (cat === 'SSD' || cat === 'HDD') ? 'drive' : 'box'} size={20} />
            </div>
            {showThumb && (
              <button
                type="button"
                onClick={() => setLightbox(true)}
                title={t('drawerViewAiPhoto')}
                style={{
                  width: 56, height: 56, borderRadius: 8,
                  border: '1px solid var(--border)', overflow: 'hidden',
                  padding: 0, background: 'var(--bg-elev)',
                  cursor: 'pointer', flexShrink: 0,
                }}
              >
                <img
                  src={scanUrl!}
                  alt={t('aiPhotoLabel')}
                  onError={() => setThumbBroken(true)}
                  style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                />
              </button>
            )}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className={'chip ' + categoryTone(cat).chip}>{cat}</span>
                {!readOnly && !catOpen && (
                  <button type="button" className="dw-cat-link" onClick={() => setCatOpen(true)}>
                    {t('changeCategory')}
                  </button>
                )}
                {cat === 'Other' && !!(line.itemType ?? '').trim() && (
                  <span className="chip">{line.itemType}</span>
                )}
                <span>
                  {cat === 'RAM' && `${line.brand ?? '—'} ${line.capacity ?? ''} ${line.generation ?? ''}`.trim()}
                  {cat === 'SSD' && `${line.brand ?? '—'} ${line.capacity ?? ''} ${line.interface ?? ''}`.trim()}
                  {cat === 'HDD' && `${line.brand ?? '—'} ${line.capacity ?? ''} ${line.rpm ? line.rpm + 'rpm' : ''}`.trim()}
                  {cat === 'Other' && ((line.description ?? '').trim() || (line.partNumber ?? '').trim() || t('drawerUntitledItem'))}
                </span>
              </div>
              {(line.brand || line.description || line.partNumber) && (
                <div style={{ fontSize: 11.5, color: 'var(--fg-subtle)', marginTop: 2, fontFamily: 'JetBrains Mono, monospace' }}>
                  {line.partNumber || '—'} · {t('qtyShort', { n: line.qty })} · {t('drawerCostSummary', { cost: fmtUSD(qty * cost, locale) })}
                </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              <button className="btn icon sm" onClick={onClose} title={t('drawerCloseEdit')}>
                <Icon name="x" size={14} />
              </button>
            </div>
          </div>

          {/* A disabled fieldset is what actually freezes the form: the
              Combobox's chevron and menu rows are buttons sitting outside its
              input, so a pointer-events rule on inputs alone leaves the
              dropdown live. `order-readonly` only supplies the muted look. */}
          <fieldset
            disabled={readOnly}
            className={readOnly ? 'order-readonly' : undefined}
            style={{ padding: 16, display: 'grid', gap: 14, border: 'none', margin: 0, minInlineSize: 0 }}
          >
            {readOnly && (
              <div
                role="status"
                style={{
                  padding: '8px 12px', borderRadius: 8, fontSize: 12.5,
                  background: 'var(--bg-soft)', border: '1px solid var(--border)',
                  color: 'var(--fg-muted)',
                  display: 'flex', alignItems: 'center', gap: 8,
                }}
              >
                <Icon name="lock" size={13} />
                <span>{readOnlyNote ?? t('drawerReadOnly')}</span>
              </div>
            )}
            {showDropzone && (
              <>
                <input
                  ref={aiFileInputRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={onAiFileChosen}
                />
                {camOpen ? (
                  <DeskCamera busy={aiBusy} onCapture={f => { void onCamCapture(f); }} onClose={() => setCamOpen(false)} />
                ) : (
                <div
                  role="button"
                  tabIndex={aiBusy ? -1 : 0}
                  aria-label={t('aiLabelCapture')}
                  aria-disabled={aiBusy || undefined}
                  className={'ai-dropzone' + (aiDragOver ? ' is-dragover' : '') + (aiBusy ? ' is-busy' : '')}
                  onClick={onAiUpload}
                  onKeyDown={onAiKeyDown}
                  onDragEnter={e => { if (aiBusy) return; e.preventDefault(); setAiDragOver(true); }}
                  onDragOver={e => {
                    if (aiBusy) return;
                    e.preventDefault();
                    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
                    if (!aiDragOver) setAiDragOver(true);
                  }}
                  onDragLeave={e => {
                    if (aiBusy) return;
                    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                    setAiDragOver(false);
                  }}
                  onDrop={e => {
                    e.preventDefault();
                    setAiDragOver(false);
                    if (aiBusy) return;
                    scannedByCamRef.current = false;
                    if (e.dataTransfer?.files?.length) void handleAiFile(e.dataTransfer.files);
                  }}
                >
                  {aiBusy && <span className="scan-line" />}
                  <div className="ai-dropzone-badge">
                    <Icon name="sparkles" size={22} />
                  </div>
                  <div className="ai-dropzone-body">
                    <div className="ai-dropzone-title-row">
                      <span className="ai-dropzone-title">{t('aiLabelCapture')}</span>
                      <span className="ai-dropzone-tag">{t('aiDropzoneTag')}</span>
                    </div>
                    <div className="ai-dropzone-sub">
                      {aiBusy ? (
                        <span style={{ color: 'var(--accent-strong)', fontWeight: 500 }}>
                          {t('readingLabel')}
                        </span>
                      ) : (
                        <>
                          {t('aiDropzoneSubLead')}{' '}
                          <span className="accent">{t('aiDropzoneSubCta')}</span>{' '}
                          {t('aiDropzoneSubTail')}
                        </>
                      )}
                    </div>
                  </div>
                  <div className="ai-dropzone-status">
                    {aiBusy ? (
                      <span className="ai-dot" />
                    ) : (
                      <span style={{ color: 'var(--fg-subtle)', fontFamily: 'inherit' }}>
                        {t('aiDropzoneHint')}
                      </span>
                    )}
                  </div>
                </div>
                )}
                {!camOpen && (
                  <div className="desk-cam-launch">
                    <button type="button" className="btn sm" onClick={() => setCamOpen(true)} disabled={aiBusy}>
                      <Icon name="camera" size={12} /> {t('deskCamera')}
                    </button>
                  </div>
                )}
                {aiError && (
                  <div
                    role="alert"
                    style={{
                      padding: '10px 12px',
                      background: 'rgba(220,40,40,0.08)',
                      border: '1px solid rgba(220,40,40,0.25)',
                      borderRadius: 8, fontSize: 12, color: 'var(--neg, #b22)',
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                    }}
                  >
                    <span>{aiError}</span>
                    <button className="btn icon sm" onClick={() => setAiError(null)} title={t('dismiss')}>
                      <Icon name="x" size={12} />
                    </button>
                  </div>
                )}
                {aiNotice && (
                  <div
                    role="alert"
                    style={{
                      padding: '8px 12px', borderRadius: 8, fontSize: 12,
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                      ...(aiNoticeSeverity === 'severe'
                        ? { background: 'rgba(220,40,40,0.08)', border: '1px solid rgba(220,40,40,0.25)', color: 'var(--neg, #b22)' }
                        : aiNoticeSeverity === 'warn'
                          ? { background: 'var(--warn-soft, #fef3c7)', border: '1px solid var(--warn, #f59e0b)', color: 'var(--warn-strong, #92400e)' }
                          : { color: 'var(--fg-subtle)' }),
                    }}
                  >
                    <span>{aiNotice}</span>
                    <button className="btn icon sm" onClick={() => setAiNotice(null)} title={t('dismiss')}>
                      <Icon name="x" size={12} />
                    </button>
                  </div>
                )}
              </>
            )}
            {cat === 'RAM' && !readOnly && (
              <ScanPartNotice
                check={partCheck}
                onRetake={showDropzone
                  ? () => { if (scannedByCamRef.current) setCamOpen(true); else onAiUpload(); }
                  : undefined}
              />
            )}
            {duplicateOnLines && duplicateOnLines.length > 0 && (
              <div
                role="status"
                style={{
                  padding: '8px 12px', borderRadius: 8, fontSize: 12.5,
                  background: 'var(--warn-soft, #fef3c7)',
                  border: '1px solid var(--warn, #f59e0b)',
                  color: 'var(--warn-strong, #92400e)',
                  display: 'flex', alignItems: 'center', gap: 8,
                }}
              >
                <Icon name="alert" size={13} />
                <span>
                  {duplicateOnLines.length === 1
                    ? t('dupPartDrawerOne', { line: duplicateOnLines[0] })
                    : t('dupPartDrawerMany', { lines: duplicateOnLines.join(', ') })}
                </span>
              </div>
            )}
            {!editing && line.scanImageUrl && (
              <img
                src={line.scanImageUrl}
                alt={t('drawerCapturedLabel')}
                style={{ maxWidth: 220, borderRadius: 8, border: '1px solid var(--border)', marginBottom: 12 }}
              />
            )}
            {/* A line filed under the wrong category is corrected here rather
                than deleted and retyped. Switching blanks the fields the old
                category owned — announced with an undo, since the values are
                gone from the form the moment the select changes. */}
            <div className="dw-cat-switch">
              {catOpen && (
                <>
                  <label className="label" htmlFor={`dw-cat-${idx}`}>{t('category')}</label>
                  <select
                    id={`dw-cat-${idx}`}
                    className="select"
                    value={cat}
                    disabled={readOnly}
                    autoFocus
                    onChange={e => {
                      const next = e.target.value as Category;
                      setCatOpen(false);
                      if (next === cat) return;
                      const cleared = clearedBySwitch(line as unknown as Record<string, unknown>, next);
                      setUndo(cleared.length ? { line, cleared } : null);
                      onChange(switchLineCategory(line, next) as Partial<Line>);
                    }}
                  >
                    {addableCategories().map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </>
              )}
              {undo && (
                <div className="dw-cat-note" role="status">
                  <Icon name="alert" size={13} style={{ marginTop: 1, flexShrink: 0 }} />
                  <span>
                    {t('drawerCatCleared', {
                      fields: undo.cleared
                        .map(f => t(SPEC_FIELD_LABEL_KEY[f] ?? f))
                        .join(lang === 'zh' ? '、' : ', '),
                    })}
                  </span>
                  <button
                    type="button"
                    onClick={() => { onChange(undo.line); setUndo(null); }}
                  >{t('undo')}</button>
                </div>
              )}
            </div>

            {photoCtx && (() => {
              const shots = linePhotos(line as unknown as Parameters<typeof linePhotos>[0]);
              // The AI capture dropzone sits directly above and produces this
              // line's photo, so an empty "add a photo" slot underneath asks
              // for something the flow is about to supply. Once a picture
              // exists — scanned or uploaded — the strip earns its place: it
              // shows what was captured and takes more.
              if (showDropzone && shots.length === 0 && photoCtx.pending.length === 0) return null;
              return (
                <LinePhotoStrip
                  photos={shots}
                  pending={photoCtx.pending}
                  onAdd={photoCtx.onAddFiles}
                  onRemove={photoCtx.onRemoveSaved}
                  onRemovePending={photoCtx.onRemovePending}
                  readOnly={readOnly}
                  busy={photoCtx.busy}
                />
              );
            })()}

            {cat === 'RAM' && <RamFields line={line} set={set} missing={missing} />}
            {cat === 'SSD' && <SsdFields line={line} set={set} missing={missing} />}
            {cat === 'HDD' && <HddFields line={line} set={set} missing={missing} />}
            {cat === 'Other' && <OtherFields line={line} set={set} missing={missing} />}

            {/* SSDs are received as anonymous bulk lots — nobody keys in
                per-drive serials at purchase, so the field only invited
                count-mismatch errors. A line that already carries serials
                (pre-rule data, scan fill) keeps the field: the shared
                count-vs-qty validator still checks them, and a hidden field
                would make its 400 unfixable. String-typed (not non-blank) so
                clearing the textarea to retype doesn't unmount it mid-edit —
                a fresh line starts undefined. */}
            {(cat !== 'SSD' || typeof line.serialNumber === 'string') && (
            <div className="field">
              <label className="label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Icon name="hash" size={12} style={{ color: 'var(--fg-subtle)' }} />
                {t('serialNumbers')}
                {cat === 'RAM' && (line.generation ?? '').trim().toUpperCase() === 'DDR5' ? (
                  <span style={{ color: 'var(--neg)', fontWeight: 400 }}>* {t('serialRequiredDdr5')}</span>
                ) : (
                  <span className="muted" style={{ fontWeight: 400 }}>· {t('optional')}</span>
                )}
                {snCount > 0 && (
                  <span className="chip accent" style={{ fontSize: 10, marginLeft: 'auto' }}>
                    {t('serialCount', { n: snCount })}
                  </span>
                )}
              </label>
              <SerialChipsField
                value={line.serialNumber ?? ''}
                onChange={v => set({ serialNumber: v })}
                placeholder={t('serialNumbersPh')}
              />
              <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                {cat === 'RAM' && (line.generation ?? '').trim().toUpperCase() === 'DDR5'
                  ? t('serialNumbersHintDdr5')
                  : t('serialNumbersHint')}
              </div>
            </div>
            )}

            <div style={{
              display: 'grid',
              gridTemplateColumns: '90px 1fr 1fr 1fr',
              gap: 14, alignItems: 'end',
              padding: 14, background: 'var(--bg-soft)', borderRadius: 10,
            }}>
              <div className={'field' + (missing.has('qty') ? ' is-missing' : '')}>
                <label className="label" htmlFor={lineQtyInputId(idx)}>{t('qty')} <span className="req">*</span></label>
                <input
                  id={lineQtyInputId(idx)}
                  aria-invalid={missing.has('qty') || undefined}
                  className="input"
                  type="number"
                  // A line already on the PO may be counted down to 0.
                  min={'_id' in line && line._id ? 0 : 1}
                  value={line.qty}
                  onChange={e => set({ qty: e.target.value })}
                />
              </div>
              <div className={'field' + (missing.has('unitCost') ? ' is-missing' : '')}>
                <label className="label">{t('unitCost')} <span className="req">*</span></label>
                <input
                  aria-invalid={missing.has('unitCost') || undefined}
                  className="input mono"
                  type="number"
                  step="0.01"
                  value={line.unitCost}
                  onChange={e => set({ unitCost: e.target.value, totalCost: undefined })}
                  placeholder="0.00"
                />
              </div>
              <div className="field">
                <label className="label">{t('totalCost')}</label>
                <input
                  className="input mono"
                  type="number"
                  step="0.01"
                  value={line.totalCost !== undefined ? line.totalCost : (qty * cost ? (qty * cost).toFixed(2) : '')}
                  onChange={e => {
                    const v = e.target.value;
                    const newTotal = Number(v);
                    const newUnit = qty > 0 && newTotal > 0 ? +(newTotal / qty).toFixed(2) : line.unitCost;
                    set({ totalCost: v, unitCost: String(newUnit) });
                  }}
                  placeholder="0.00"
                />
              </div>
              {!sellOutside && sellField}
            </div>

            {/* What the recorded market says, while the buy can still change.
                Rendered below the cost fields so the numbers it offers sit
                next to the ones they'd replace. */}
            <MarketAssist
              market={market ?? null}
              unitCost={cost}
              locale={locale}
              disabled={readOnly}
              onUseMaxBuy={v => set({ unitCost: String(v), totalCost: undefined })}
              onUseSellPrice={v => set({ sellPrice: String(v) })}
            />

            {(editing || line.sellPrice != null) && (
              <div style={{
                display: 'flex', gap: 18, fontSize: 12, color: 'var(--fg-subtle)',
                padding: '0 4px', flexWrap: 'wrap',
              }}>
                <span>{t('revenue')} <span className="mono" style={{ color: 'var(--fg)', fontWeight: 600 }}>{fmtUSD(revenue, locale)}</span></span>
                <span>{t('profit')} <span className="mono" style={{ color: profit >= 0 ? 'var(--pos)' : 'var(--warn)', fontWeight: 600 }}>{fmtUSD(profit, locale)}</span></span>
                <span>{t('margin')} <span className="mono" style={{ color: 'var(--fg)', fontWeight: 600 }}>{margin.toFixed(1)}%</span></span>
                {lossy && <span style={{ color: 'var(--warn)', fontWeight: 600 }}>⚠ {t('drawerLossyWarn')}</span>}
              </div>
            )}
          </fieldset>

          {/* A disabled fieldset disables every descendant, so the one field
              that outlives the lock has to sit outside it. */}
          {sellOutside && (
            <div style={{ padding: '0 16px 16px', display: 'grid', gap: 6 }}>
              {sellField}
              <div style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>{t('sellPriceStillEditable')}</div>
            </div>
          )}

          {/* Named where it can be closed, and for as long as it is true: a
              toast that names eight fields and then clears itself leaves the
              user hunting for them up the form. */}
          {!readOnly && !line._confirmed && missingFields && (
            <div className="dw-still-needed" role="status">
              <Icon name="alert" size={12} />
              <span>{t('drawerStillNeeded', { fields: missingFields })}</span>
            </div>
          )}

          {/* Outside the fieldset — Close must stay live while the form is
              disabled. */}
          <div style={{
            display: 'flex', justifyContent: readOnly ? 'flex-end' : 'space-between', gap: 8,
            padding: '12px 18px',
            borderTop: '1px solid var(--border)', background: 'var(--bg-soft)',
          }}>
            {readOnly ? (
              sellOutside && onSavePrice ? (
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn" onClick={onClose}>{t('cancel')}</button>
                  <button
                    className="btn accent"
                    disabled={confirming}
                    onClick={() => {
                      setConfirming(true);
                      void onSavePrice()
                        .then(ok => { if (ok) onClose(); })
                        .finally(() => setConfirming(false));
                    }}
                  >
                    <Icon name="check" size={13} /> {t('save')}
                  </button>
                </div>
              ) : (
                <button className="btn" onClick={onClose}>{t('close')}</button>
              )
            ) : (
              <>
                <button
                  className="btn"
                  onClick={() => { onRemove(); onClose(); }}
                  disabled={!canRemove}
                  style={canRemove ? { color: 'var(--neg)' } : undefined}
                >
                  <Icon name="trash" size={13} /> {t('poRemoveProduct')}
                </button>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {line._confirmed && (
                    <span className="chip pos" style={{ fontSize: 11 }}>
                      <Icon name="check" size={10} /> {t('drawerConfirmed')}
                    </span>
                  )}
                  <button className="btn" onClick={onClose}>{t('cancel')}</button>
                  <button
                    className="btn accent"
                    disabled={confirming || line._confirmed}
                    onClick={() => { void confirmLine(line._partKept); }}
                  >
                    <Icon name="check" size={13} /> {confirming ? t('drawerConfirming') : t('drawerConfirmLine')}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
      {brandDialog && (
        <BrandConfirmDialog
          photoUrl={scanUrl && !scanUrl.startsWith('data:image/placeholder') ? scanUrl : null}
          // Only an off-catalog value can be quoted back as the AI's reading:
          // the brand field is a <select>, so anything not in the catalog got
          // there from the scan. A catalog value might be the purchaser's own
          // pick, and attributing it to the model would be a lie.
          aiRead={RAM_BRANDS.includes((line.brand ?? '').trim()) ? null : ((line.brand ?? '').trim() || null)}
          brand={line.brand}
          onConfirm={b => { set({ brand: b, _brandNeedsConfirm: false }); setBrandDialog(false); }}
          onRetake={showDropzone
            ? () => {
              setBrandDialog(false);
              if (scannedByCamRef.current) setCamOpen(true);
              else onAiUpload();
            }
            : undefined}
          onCancel={() => setBrandDialog(false)}
        />
      )}
      {partDialog && (
        <RamPartMismatchDialog
          line={line}
          onUse={patch => { set(patch); setPartDialog(false); }}
          onUsePart={partNumber => { set({ partNumber }); setPartDialog(false); }}
          onKeep={() => {
            // Passed on as well: the write to the line lands after this runs.
            const key = partQuestionKey(line);
            set({ _partKept: key });
            setPartDialog(false);
            void confirmLine(key);
          }}
          onCancel={() => setPartDialog(false)}
        />
      )}
      {lightbox && scanUrl && (
        <ImageLightbox url={scanUrl} alt={t('aiPhotoLabel')} onClose={() => setLightbox(false)} />
      )}
    </div>
  );
}
