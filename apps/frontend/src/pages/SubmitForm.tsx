import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { RolePreviewBanner } from '../components/RolePreviewBanner';
import { confirmDiscard, useUnsavedGuard } from '../lib/unsavedGuard';
import { PhHeader } from '../components/PhHeader';
import { PhCategoryFields } from '../components/PhCategoryFields';
import { useT } from '../lib/i18n';
import { AI_CONFIDENCE_FLOOR, AI_UNREADABLE_FLOOR } from '../lib/status';
import { validateScan, stripUnmatched, ramBrandNeedsConfirm } from '../lib/scanValidation';
import { aiCaptureEnabled } from '../lib/lookups';
import { CONDITIONS } from '../lib/catalog';
import { fmtUSD } from '../lib/format';
import type { Category, DraftLine, ScanResponse } from '../lib/types';
import { ImageLightbox } from '../components/ImageLightbox';
import { LinePhotoStrip, type PendingPhoto } from '../components/LinePhotoStrip';
import type { LinePhoto } from '../lib/linePhotos';
import { parseSerials } from '../components/SerialNumbers';
import { showWarnToast } from '../lib/errorToast';
import { cascadePatch, synthesizePartNumber, serialIssue } from '@recycle-erp/shared';
import { lineRequirements, missingFieldNames } from '../lib/lineRequirements';
import { SerialCheckDialog, type SerialLineIssue } from '../components/SerialCheckDialog';
import { lineRef } from '../lib/productNo';
import { SnScanner } from '../components/SnScanner';
import { SerialChipsField } from '../components/SerialChipsField';
import { addSerials } from '../lib/serialField';
import { BrandConfirmDialog } from '../components/BrandConfirmDialog';
import { MarketAssist } from '../components/MarketAssist';
import { useMarketLookup } from '../lib/useMarketLookup';
import { useChipFill } from '../lib/useChipFill';
import { RamPartMismatchDialog, ScanPartNotice, useRamPartFill } from '../components/RamPartCheck';
import { partQuestionKey, partQuestionPending } from '../lib/ramPartQuestion';
import { roundedLotTotal, unitFromTotal } from '../lib/lineTotal';

type Props = {
  category: Category;
  detected: ScanResponse | null;
  lineCount: number;
  editingLineIdx?: number | null;
  // The line's "new n" among the order's unsaved lines, as the review list
  // shows it; null once it has a #.
  newNo?: number | null;
  existingLine?: DraftLine;
  // A saved line of an existing order: it may be counted down to 0, where a
  // line being captured needs at least 1.
  allowZeroQty?: boolean;
  onSaveLine: (line: DraftLine, opts?: { addAnother?: boolean }) => void;
  // A new line of a new PO: offer to save it and open a blank one of the same
  // kind, for a pile of the same parts.
  canAddAnother?: boolean;
  // The save is still being written and the form stays up until it lands, so
  // a second tap would send the line a second time.
  saving?: boolean;
  onCancel: () => void;
  onBack?: () => void;
  // Re-open the Camera page (take or upload a label photo). The current draft
  // is handed back so the new scan merges into it instead of rebuilding it.
  onRescan: (draft: DraftLine) => void;
  // In-progress draft carried across a rescan trip through the Camera page.
  rescanDraft?: DraftLine | null;
  // Where this line's photos live. A line that has no server id yet has nowhere
  // to put a picture, so the shell buffers the picks and uploads them once the
  // save returns an id; they show here as local previews meanwhile. The shell
  // owns the state because this screen unmounts the moment the line is saved.
  photoCtx: {
    photosFor: (line: DraftLine) => LinePhoto[];
    pendingFor: (line: DraftLine) => PendingPhoto[];
    busy: boolean;
    onAddFiles: (line: DraftLine, files: FileList | null) => void;
    onRemovePending: (line: DraftLine, p: PendingPhoto) => void;
    onRemoveSaved: (line: DraftLine, p: LinePhoto) => void;
  };
};

const blankDefaults = (category: Category): DraftLine => ({
  _cid: crypto.randomUUID(),
  category,
  brand: null,
  capacity: null,
  type: null,
  generation: null,
  classification: null,
  rank: null,
  speed: null,
  interface: null,
  formFactor: null,
  description: null,
  partNumber: '',
  // One is the common case, and a blank box with a "1" placeholder looked
  // filled until Save refused it.
  qty: 1,
  unitCost: 0,
  sellPrice: null,
  condition: undefined,
  scanImageId: null,
  scanConfidence: null,
});

const aiPatch = (scan: ScanResponse): Partial<DraftLine> => {
  const f = scan.extracted ?? {};
  const out: Partial<DraftLine> = {};
  if (f.brand)          out.brand          = f.brand as string;
  if (f.capacity)       out.capacity       = f.capacity as string;
  if (f.type)           out.type           = f.type as string;
  if (f.generation)     out.generation     = f.generation as string;
  if (f.classification) out.classification = f.classification as string;
  if (f.rank)           out.rank           = f.rank as string;
  if (f.speed)          out.speed          = f.speed as string;
  if (f.interface)      out.interface      = f.interface as string;
  if (f.formFactor)     out.formFactor     = f.formFactor as string;
  if (f.description)    out.description    = f.description as string;
  if (f.rpm)            out.rpm            = Number(f.rpm);
  if (f.partNumber)     out.partNumber     = f.partNumber as string;
  out.scanImageId = scan.imageId ?? null;
  out.scanConfidence = scan.confidence ?? null;
  return out;
};

const aiDefaults = (category: Category, scan: ScanResponse): DraftLine => {
  const f = scan.extracted ?? {};
  return {
    _cid: crypto.randomUUID(),
    category,
    brand:          (f.brand as string)          ?? null,
    capacity:       (f.capacity as string)       ?? null,
    type:           (f.type as string)           ?? null,
    generation:     (f.generation as string)     ?? null,
    classification: (f.classification as string) ?? null,
    rank:           (f.rank as string)           ?? null,
    speed:          (f.speed as string)          ?? null,
    interface:      (f.interface as string)      ?? null,
    formFactor:     (f.formFactor as string)     ?? null,
    description:    (f.description as string)    ?? null,
    rpm:            f.rpm ? Number(f.rpm) : null,
    partNumber:     (f.partNumber as string)     ?? '',
    qty: 1,
    unitCost: 0,
    sellPrice: null,
    condition: undefined,
    scanImageId: scan.imageId ?? null,
    scanConfidence: scan.confidence ?? null,
  };
};

export function SubmitForm({ category, detected, lineCount, editingLineIdx, newNo, existingLine, allowZeroQty = false, onSaveLine, canAddAnother = false, saving = false, onCancel, onBack, onRescan, rescanDraft, photoCtx }: Props) {
  const { t, lang, locale } = useT();
  const isEditing = editingLineIdx != null;
  const aiFilled = !!detected;
  const isFirst = lineCount === 0 && !isEditing;

  // Initial form values:
  //   - Editing an existing line → start from that line's values, optionally
  //     patched by AI-extracted fields (when re-scanning). The patch only
  //     includes keys the scan actually returned, so user-entered data
  //     (qty/cost/sell/condition and any field the scan missed) is preserved.
  //   - New line + AI scan → fields from the scan, scalars left at sensible
  //     blanks.
  //   - New line, manual → all blank.
  // When returning from a rescan, merge the new scan into the draft the user
  // was editing (rescanDraft) — even for a brand-new, unsaved line — so typed
  // values survive the trip through the Camera page.
  // Filter out AI extractions whose values aren't in the catalog before they
  // hit the form. A <select> whose value isn't an <option> renders empty, so
  // unrecognized values would silently disappear; the warning banner below
  // surfaces them instead so the user can verify or pick from the dropdown.
  const validation = validateScan(category, detected?.extracted);
  const cleanDetected: ScanResponse | null = detected
    ? { ...detected, extracted: stripUnmatched(detected.extracted ?? {}, validation.unmatched) }
    : null;
  // A scan lands through the spec cascade like a pick does, so a label read as
  // SODIMM next to a Server type comes out Laptop, with the Class winning.
  const mergeBase = rescanDraft ?? (isEditing ? existingLine : undefined);
  const scanned = (base: DraftLine, patch: Partial<DraftLine>): DraftLine =>
    ({ ...base, ...cascadePatch(category, base, patch) });
  const initial: DraftLine = mergeBase
    ? (cleanDetected ? scanned(mergeBase, aiPatch(cleanDetected)) : mergeBase)
    : (cleanDetected ? scanned(blankDefaults(category), aiDefaults(category, cleanDetected)) : blankDefaults(category));

  const [line, setLine] = useState<DraftLine>(initial);
  // Qty and unit cost are typed as raw text so a new line starts blank instead
  // of a literal 0 the user has to select and delete before typing. The number
  // the form works with is parsed off these, so a half-typed value never
  // rewrites what's on screen.
  const [qtyRaw, setQtyRaw] = useState(() => (initial.qty || (allowZeroQty && initial.qty === 0) ? String(initial.qty) : ''));
  const [costRaw, setCostRaw] = useState(() => (initial.unitCost || isEditing ? String(initial.unitCost ?? 0) : ''));
  // A lot total being typed, held as text for the same reason; null shows the
  // total derived from qty × unit cost. Re-deriving it on every keystroke
  // snapped "2" to "2.00" and rounded each later digit away.
  const [totalRaw, setTotalRaw] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState(false);
  const [thumbBroken, setThumbBroken] = useState(false);
  // Tracks which fields the user has touched since the AI populated them.
  // An AI-filled field stays red-bordered (low-confidence cue) until the user
  // edits it, at which point the red clears — "you've verified this one".
  const [edited, setEdited] = useState<ReadonlySet<keyof DraftLine>>(() => new Set());
  // A field the user changed is an edit nobody has saved: Cancel and Back
  // ask first, and so does a reload.
  // On the phone this form is drawn by capture state, not by the route, so a
  // route change leaves it standing and loses nothing; only its own Back and
  // Cancel discard, and they ask.
  useUnsavedGuard(edited.size > 0, () => true);
  const leave = () => { void confirmDiscard().then(ok => { if (ok) (onBack ?? onCancel)(); }); };
  // Cleared by tapping "Enter manually" in the unreadable banner so the user
  // can type values without the warning hovering over them.
  const [unreadableDismissed, setUnreadableDismissed] = useState(false);
  // Holds the auto-generated part # awaiting the user's confirm (blank-PN save).
  const [pnGen, setPnGen] = useState<string | null>(null);
  // Serial-rule violation (DDR5 requires serials; serial count must equal
  // qty) caught at save time — shown as a blocking dialog, nothing persists.
  const [serialIssues, setSerialIssues] = useState<SerialLineIssue[] | null>(null);
  // Full-screen QR scanner for the serial field.
  const [snScanOpen, setSnScanOpen] = useState(false);
  // Brand re-confirm: the AI put no name to this module (omitted the brand,
  // read "Other", or read something off our catalog), so the purchaser has to
  // look at the photo again and say what it is before the line can be saved.
  const [brandConfirmed, setBrandConfirmed] = useState(false);
  const [brandDialog, setBrandDialog] = useState(false);
  // Save asks about each part # disagreement once (lib/ramPartQuestion). A
  // saved line's own were asked when it was saved, so an edit asks only about
  // one it changes or adds.
  const [partDialog, setPartDialog] = useState(false);
  const [partKept, setPartKept] = useState<string | null>(
    () => (isEditing && existingLine ? partQuestionKey({ ...existingLine, category }) : null));
  // The fields the last Save was refused for. Each clears as it is changed;
  // `invalidSeq` brings the first one into view on every refused Save.
  const [invalid, setInvalid] = useState<ReadonlySet<string>>(() => new Set());
  const [invalidSeq, setInvalidSeq] = useState(0);
  const formRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!invalidSeq) return;
    const first = formRef.current?.querySelector<HTMLElement>('.field-invalid');
    first?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    first?.focus({ preventScroll: true });
  }, [invalidSeq]);
  // Which button the save came from. A ref, not an argument: the brand, part #
  // and generated-part # questions can stand between the tap and the save.
  const addAnother = useRef(false);

  // Prefer the freshest scan (a new/re-scan's delivery URL) over the existing
  // line's stored image. Stub/dev placeholders are not real images.
  const scanUrl = detected?.deliveryUrl ?? existingLine?.scanImageUrl ?? null;
  const showThumb =
    !!scanUrl &&
    !scanUrl.startsWith('data:image/placeholder') &&
    !thumbBroken;

  const aiBrandRead = (detected?.extracted?.brand ?? '').trim();
  // Reads the raw extraction, not cleanDetected: an off-catalog brand is
  // stripped before it reaches the form, and that is exactly the case that
  // most needs a second look.
  // The second call re-runs the same rule against the line's own brand: picking
  // a real one in the Brand select answers the question the dialog would ask,
  // and asking it anyway reads as a bug. `Other` and off-catalog still prompt.
  const brandNeedsConfirm =
    category === 'RAM' && !!detected && !brandConfirmed
    && ramBrandNeedsConfirm(detected.extracted)
    && ramBrandNeedsConfirm({ brand: line.brand ?? '' });

  const snCount = parseSerials(line.serialNumber).length;
  const marketFor = useMarketLookup([line.partNumber]);
  // Written straight into the line, not through set(): `edited` marks what the
  // user changed, and this wasn't them. The saved part # (not the scanned one)
  // is what counts as already on record, so a fresh scan still fills.
  useChipFill(line, {
    enabled: true,
    savedPartNumber: isEditing ? existingLine?.partNumber : '',
    onFill: chipNumber => setLine(prev => ({ ...prev, chipNumber })),
  });
  // Same: a spec the part # filled in wasn't the user's edit, but it still
  // goes through the cascade so it can't contradict the rest of the line.
  useRamPartFill({ ...line, category }, {
    enabled: true,
    savedPartNumber: isEditing ? existingLine?.partNumber : '',
    onFill: patch => setLine(prev => ({ ...prev, ...cascadePatch(category, prev, patch as Partial<DraftLine>) })),
  });

  // A field the cascade fills or clears counts as edited too: it now follows
  // the purchaser's pick, not the scan.
  const set = <K extends keyof DraftLine>(k: K, v: DraftLine[K]) => {
    const patch = { [k]: v } as Partial<DraftLine>;
    const keys = Object.keys(cascadePatch(category, line, patch)) as (keyof DraftLine)[];
    setLine(prev => ({ ...prev, ...cascadePatch(category, prev, patch) }));
    setInvalid(prev => (keys.some(key => prev.has(key)) ? new Set([...prev].filter(f => !keys.includes(f as keyof DraftLine))) : prev));
    setEdited(prev => {
      if (keys.every(key => prev.has(key))) return prev;
      const next = new Set(prev);
      for (const key of keys) next.add(key);
      return next;
    });
  };

  // Per-field red-border set for "AI low confidence — please verify".
  // Active when overall confidence falls below the verify threshold (covers
  // both the amber 0.3–0.6 band and the red <0.3 unreadable band). Only fields
  // the AI actually populated get red; user-edited fields are cleared.
  const detectedConf = detected?.confidence ?? 1;
  const detectedIsStub = detected?.provider === 'stub';
  const showLowConfBorders = !!detected && !detectedIsStub && detectedConf < AI_CONFIDENCE_FLOOR;
  const aiPopulatedKeys: (keyof DraftLine)[] = Object.entries(cleanDetected?.extracted ?? {})
    .filter(([, v]) => v != null && v !== '')
    .map(([k]) => k as keyof DraftLine);
  const aiLowConfFields: ReadonlySet<keyof DraftLine> | undefined = showLowConfBorders
    ? new Set(aiPopulatedKeys.filter(k => !edited.has(k)))
    : undefined;

  const buildLabel = (): string => {
    if (line.category === 'RAM') return [line.brand, line.capacity, line.generation].filter(Boolean).join(' ');
    if (line.category === 'SSD') return [line.brand, line.capacity, line.interface].filter(Boolean).join(' ');
    if (line.category === 'HDD') return [line.brand, line.capacity, line.rpm ? line.rpm + 'rpm' : null].filter(Boolean).join(' ');
    // Description is optional on an Other line, so the part number — which
    // isn't — carries the name when nobody wrote one.
    return (line.description ?? '').trim() || (line.partNumber ?? '').trim() || 'Product';
  };

  const persist = (partNumber: string) =>
    onSaveLine({ ...line, label: buildLabel(), partNumber }, { addAnother: addAnother.current });

  // Part # is required. A typed value saves directly; a blank we can auto-fill
  // (e.g. a Mixed-brand SSD) prompts the confirm sheet; an un-fillable blank is
  // a hard stop. RAM lines additionally require every spec field — the toast
  // names the blanks (which include Part #, so the synth path never fires).
  // The blanks are marked on their fields once a save has asked for them,
  // and each mark clears as its field is filled.
  const [triedSave, setTriedSave] = useState(false);
  const typedRule = () => lineRequirements(
    { ...line, qty: qtyRaw.trim() === '' ? null : line.qty, unitCost: costRaw.trim() === '' ? null : line.unitCost },
    { allowZeroQty, allowZeroCost: true },
  );
  const stillMissing: ReadonlySet<string> = new Set(triedSave ? typedRule().missingKeys : []);
  const attemptSave = (kept: string | null = partKept) => {
    // Brand first, ahead of the missing-field check: what they pick here can
    // change what else the line owes (an Other module has to carry a chip #),
    // so asking afterwards would name a set of gaps that's about to move.
    if (brandNeedsConfirm) { setBrandDialog(true); return; }
    // The same rule the desktop screens ask, so a line this form accepts is
    // never one the editor then refuses to save — which used to lock the whole
    // order until someone reopened that line and filled in a brand.
    // The typed text, not the parsed number: a cleared field reads 0 there.
    const { missingKeys } = typedRule();
    const fields = missingFieldNames(missingKeys, t, lang);
    setTriedSave(true);
    setInvalid(new Set(missingKeys));
    if (fields) {
      setInvalidSeq(n => n + 1);
      showWarnToast(t('drawerStillNeeded', { fields }));
      return;
    }
    const issue = serialIssue(line);
    if (issue) {
      setSerialIssues([{
        line: lineRef(line, t, newNo),
        label: buildLabel(),
        issue,
      }]);
      return;
    }
    if (partQuestionPending({ ...line, category, _partKept: kept })) { setPartDialog(true); return; }
    const typed = (line.partNumber ?? '').trim();
    if (typed) { persist(typed); return; }
    const gen = synthesizePartNumber(line.category, line);
    if (gen) { setPnGen(gen); return; }
    setInvalid(new Set(['partNumber']));
    setInvalidSeq(n => n + 1);
    showWarnToast(t('pnRequiredThis'));
  };

  // Header text:
  //   - Edit mode:  "Edit RAM item" / sub = existing label
  //   - First-item new order: "New RAM order" / sub = AI-review or fill-in
  //   - Nth-item new order:  "Add RAM item" / sub = "New product · adding..."
  // The first line no longer names the order — a PO holds whatever kinds the
  // purchaser adds — so it is titled like every other line.
  const title = isEditing
    ? (category === 'RAM' ? t('editRamItem') : category === 'SSD' ? t('editSsdItem') : category === 'HDD' ? t('editHddItem') : t('editOtherItem'))
    : (category === 'RAM' ? t('addRamItem')  : category === 'SSD' ? t('addSsdItem')  : category === 'HDD' ? t('addHddItem')  : t('addOtherItem'));

  const sub = isEditing
    ? buildLabel()
    : isFirst
      ? (aiFilled ? t('aiReview') : t('fillIn'))
      : t('addingItem');

  return (
    <div className="phone-app">
      <RolePreviewBanner />
      <PhHeader
        title={title}
        sub={sub}
        leading={
          <button className="ph-icon-btn" onClick={leave} aria-label={t('back')}>
            <Icon name="chevronLeft" size={16} />
          </button>
        }
      />
      <div className="ph-scroll" ref={formRef} style={{ paddingBottom: canAddAnother ? 170 : 110 }}>
        {aiCaptureEnabled(category) && (
          <button
            type="button"
            className="ph-ai-capture"
            onClick={() => onRescan(line)}
            aria-label={t('aiLabelCapture')}
          >
            <span className="ph-ai-capture-badge">
              <Icon name="camera" size={20} />
            </span>
            <span className="ph-ai-capture-body">
              <span className="ph-ai-capture-title-row">
                <span className="ph-ai-capture-title">{t('aiLabelCapture')}</span>
                <span className="ph-ai-capture-tag">{t('aiDropzoneTag')}</span>
              </span>
              <span className="ph-ai-capture-sub">
                {aiFilled ? t('aiCaptureRetake') : t('aiCaptureTapToScan')}
              </span>
            </span>
            <span className="ph-ai-capture-arrow">
              <Icon name="chevronRight" size={14} />
            </span>
          </button>
        )}
        {category === 'RAM' && <ScanPartNotice check={detected?.partCheck} onRetake={() => onRescan(line)} />}
        {aiFilled && (() => {
          // Banner has four severities, escalating:
          //   stub      → demo data, not a real reading        (amber)
          //   unreadable → conf < 0.3 or no fields returned    (red, alert role) + Retake/Manual CTAs
          //   lowConf    → 0.3 ≤ conf < 0.6                    (amber, alert role)
          //   ok         → conf ≥ 0.6                          (neutral)
          const conf = detected!.confidence;
          const pct = Math.round(conf * 100);
          const isStub = detected!.provider === 'stub';
          const noFields = Object.keys(detected!.extracted ?? {}).length === 0;
          const unreadable = !isStub && (conf < AI_UNREADABLE_FLOOR || noFields);
          const lowConf = !isStub && !unreadable && conf < AI_CONFIDENCE_FLOOR;
          if (unreadable && unreadableDismissed) return null;
          const severe = unreadable;
          const warn = isStub || lowConf;
          return (
            <div
              className="ph-ai-banner"
              role={severe || warn ? 'alert' : undefined}
              style={{
                borderRadius: 12, marginTop: 6,
                ...(severe
                  ? {
                      background: 'var(--neg-soft, #fee2e2)',
                      color: 'var(--neg-strong, #991b1b)',
                      border: '1px solid var(--neg, #dc2626)',
                      display: 'block', padding: '10px 12px',
                    }
                  : warn
                    ? {
                        background: 'var(--warn-soft, #fef3c7)',
                        color: 'var(--warn-strong, #92400e)',
                        border: '1px solid var(--warn, #f59e0b)',
                      }
                    : {}),
              }}
            >
              {severe ? (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="pill-ai">AI</span>
                    <span style={{ flex: 1 }}>{t('unreadableLabel')}</span>
                    <Icon name="alert" size={13} />
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <button
                      type="button"
                      className="ph-btn dark"
                      style={{ flex: 1, padding: '10px 12px', fontSize: 13 }}
                      onClick={() => onRescan(line)}
                    >
                      <Icon name="camera" size={14} /> {t('retakePhoto')}
                    </button>
                    <button
                      type="button"
                      className="ph-btn ghost"
                      style={{ flex: 1, padding: '10px 12px', fontSize: 13 }}
                      onClick={() => setUnreadableDismissed(true)}
                    >
                      {t('enterManually')}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <span className="pill-ai">AI</span>
                  <span>
                    {isStub
                      ? t('stubScanWarn')
                      : lowConf
                        ? t('lowConfVerify', { pct })
                        : t('extractedConf', { pct })}
                  </span>
                  <Icon name={warn ? 'alert' : 'sparkles'} size={13} style={{ marginLeft: 'auto' }} />
                </>
              )}
            </div>
          );
        })()}
        {aiFilled && validation.unmatched.length > 0 && (
          <div
            role="alert"
            className="ph-ai-banner"
            style={{
              borderRadius: 12, marginTop: 6,
              display: 'block', padding: '10px 12px',
              background: 'var(--warn-soft, #fef3c7)',
              color: 'var(--warn-strong, #92400e)',
              border: '1px solid var(--warn, #f59e0b)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12.5 }}>
              <Icon name="alert" size={13} />
              <span>{t('scanUnmatchedTitle', { n: validation.unmatched.length })}</span>
            </div>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12 }}>
              {validation.unmatched.map(u => (
                <li key={u.field}>
                  <span style={{ fontWeight: 600 }}>{u.field}</span>: “{u.value}”
                </li>
              ))}
            </ul>
            <div style={{ fontSize: 11.5, marginTop: 6, opacity: 0.8 }}>
              {t('scanUnmatchedHint')}
            </div>
          </div>
        )}
        {showThumb && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              marginTop: 8,
            }}
          >
            <button
              type="button"
              onClick={() => setLightbox(true)}
              style={{
                width: 72,
                height: 72,
                borderRadius: 12,
                border: '1px solid var(--border)',
                overflow: 'hidden',
                padding: 0,
                background: 'var(--bg-soft)',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <img
                src={scanUrl!}
                alt={t('aiPhotoLabel')}
                onError={() => setThumbBroken(true)}
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            </button>
            <span style={{ fontSize: 12.5, color: 'var(--fg-subtle)' }}>{t('aiPhotoLabel')}</span>
          </div>
        )}

        {/* The capture above is the AI's reading of a label; these are pictures
            of the goods themselves. The scan keeps its own thumbnail, so only
            uploads are listed here and no image appears twice. On ai_capture
            categories the capture button sits directly above and supplies this
            line's photo, so an empty "add a photo" slot would ask for something
            the flow already covers — same rule as the desktop drawer. Once a
            picture exists (scanned or uploaded) the strip earns its place. */}
        {(() => {
          const uploads = photoCtx.photosFor(line).filter(p => p.source === 'upload');
          const queued = photoCtx.pendingFor(line);
          if (aiCaptureEnabled(category) && !showThumb && uploads.length === 0 && queued.length === 0) return null;
          return (
            <LinePhotoStrip
              photos={uploads}
              pending={queued}
              busy={photoCtx.busy}
              onAdd={files => photoCtx.onAddFiles(line, files)}
              onRemove={p => photoCtx.onRemoveSaved(line, p)}
              onRemovePending={p => photoCtx.onRemovePending(line, p)}
            />
          );
        })()}

        <PhCategoryFields category={category} value={line} onChange={set} aiFilled={aiFilled} aiLowConfFields={aiLowConfFields} missing={stillMissing} />

        {/* SSDs are received as anonymous bulk lots — nobody keys in per-drive
            serials at purchase, so the field only invited count-mismatch
            errors. A line that already carries serials (pre-rule data, scan
            fill) keeps the field: the shared count-vs-qty validator still
            checks them, and a hidden field would make its 400 unfixable.
            String-typed (not non-blank) so clearing the textarea to retype
            doesn't unmount it mid-edit — a fresh line starts undefined. */}
        {(line.category !== 'SSD' || typeof line.serialNumber === 'string') && (
        <div className="ph-field">
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Icon name="hash" size={12} style={{ color: 'var(--fg-subtle)' }} />
            {t('serialNumbers')}
            {line.category === 'RAM' && (line.generation ?? '').trim().toUpperCase() === 'DDR5' ? (
              <span style={{ color: 'var(--neg)', fontWeight: 400 }}>* {t('serialRequiredDdr5')}</span>
            ) : (
              <span style={{ color: 'var(--fg-subtle)', fontWeight: 400 }}>· {t('optional')}</span>
            )}
            {snCount > 0 && (
              <span className="chip accent" style={{ fontSize: 10, marginLeft: 'auto' }}>{t('serialCount', { n: snCount })}</span>
            )}
          </label>
          <SerialChipsField
            value={line.serialNumber ?? ''}
            onChange={v => set('serialNumber', v)}
            placeholder={t('serialNumbersPh')}
            onScan={() => setSnScanOpen(true)}
          />
          <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 4 }}>
            {line.category === 'RAM' && (line.generation ?? '').trim().toUpperCase() === 'DDR5'
              ? t('serialNumbersHintDdr5')
              : t('serialNumbersHint')}
          </div>
        </div>
        )}

        <div className="ph-field-row">
          <div className={'ph-field' + (stillMissing.has('qty') ? ' is-missing' : '')}>
            <label htmlFor="ph-line-qty">{t('quantity')}<span style={{ color: 'var(--neg)', marginLeft: 2 }}>*</span></label>
            <input
              id="ph-line-qty"
              className={'input' + (invalid.has('qty') ? ' field-invalid' : '')}
              aria-invalid={invalid.has('qty') || undefined}
              type="number"
              min={allowZeroQty ? 0 : 1}
              inputMode="numeric"
              value={qtyRaw}
              onChange={e => {
                setQtyRaw(e.target.value);
                const qty = parseInt(e.target.value, 10) || 0;
                set('qty', qty);
                // A total typed ahead of the quantity is what was agreed; the
                // unit cost follows it once there's a quantity to divide by.
                const unit = totalRaw == null ? null : unitFromTotal(totalRaw, qty);
                if (unit != null) { set('unitCost', unit); setCostRaw(String(unit)); }
              }}
            />
            {invalid.has('qty') && <div className="ph-field-error">{t('phFieldNeeded')}</div>}
          </div>
          <div className="ph-field">
            <label>{t('condition')}</label>
            <select className="select" value={line.condition ?? 'Pulled — Tested'} onChange={e => set('condition', e.target.value)}>
              {/* Orphan-safe: if the stored value isn't in the live catalog
                  (renamed or removed), render it as a one-off option so the
                  user still sees what was saved instead of an empty select. */}
              {line.condition && !CONDITIONS.includes(line.condition) && (
                <option value={line.condition}>{line.condition}</option>
              )}
              {CONDITIONS.map(c => <option key={c}>{c}</option>)}
            </select>
          </div>
        </div>

        {/* Pricing row mirrors desktop LineDrawer: qty → unit → total
            (always shown so a purchaser can enter the negotiated bulk total
            instead of computing per-unit). Sell price only appears in edit
            mode, matching the desktop drawer. */}
        <div className="ph-field-row" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
          <div className={'ph-field' + (stillMissing.has('unitCost') ? ' is-missing' : '')}>
            <label htmlFor="ph-line-cost">{t('unitCost')}<span style={{ color: 'var(--neg)', marginLeft: 2 }}>*</span></label>
            <input
              id="ph-line-cost"
              className={'input mono' + (invalid.has('unitCost') ? ' field-invalid' : '')}
              aria-invalid={invalid.has('unitCost') || undefined}
              type="number"
              step="0.01"
              min={0}
              inputMode="decimal"
              placeholder="0.00"
              value={costRaw}
              onChange={e => {
                setCostRaw(e.target.value);
                setTotalRaw(null);
                set('unitCost', parseFloat(e.target.value) || 0);
              }}
            />
            {invalid.has('unitCost') && <div className="ph-field-error">{t('phFieldNeeded')}</div>}
          </div>
          <div className="ph-field">
            <label>{t('totalCost')}</label>
            <input
              className="input mono"
              type="number"
              step="0.01"
              min={0}
              inputMode="decimal"
              placeholder="0.00"
              value={totalRaw ?? (line.qty * line.unitCost ? (line.qty * line.unitCost).toFixed(2) : '')}
              onChange={e => {
                setTotalRaw(e.target.value);
                const unit = unitFromTotal(e.target.value, line.qty);
                if (unit == null) return;
                set('unitCost', unit);
                setCostRaw(String(unit));
              }}
            />
            {/* The typed total stays on screen (a later quantity re-divides
                it), so say plainly when the line will not save as typed. */}
            {(() => {
              const rounded = totalRaw == null ? null : roundedLotTotal(totalRaw, line.qty);
              return rounded && (
                <div style={{ fontSize: 11.5, color: 'var(--warn)', marginTop: 4 }}>
                  {t('lotTotalRounds', { saved: fmtUSD(rounded.saved, locale), qty: line.qty, unit: fmtUSD(rounded.unit, locale) })}
                </div>
              );
            })()}
          </div>
          <div className="ph-field">
            <label>{t('sellPrice')}</label>
            <input
              className="input mono"
              type="number"
              step="0.01"
              min={0}
              inputMode="decimal"
              value={line.sellPrice ?? ''}
              placeholder="—"
              onChange={e => set('sellPrice', e.target.value === '' ? null : parseFloat(e.target.value) || 0)}
            />
          </div>
        </div>

        {/* Same recorded-market panel the desktop drawer shows — the phone is
            where most capture actually happens, so it needs the buy guidance
            more, not less. */}
        <MarketAssist
          market={marketFor(line.partNumber)}
          unitCost={line.unitCost || 0}
          locale={locale}
          // costRaw is what the input actually renders, so applying a price has
          // to move both — same pairing the total-cost field does above.
          onUseMaxBuy={v => { set('unitCost', v); setCostRaw(String(v)); setTotalRaw(null); }}
          onUseSellPrice={v => set('sellPrice', v)}
        />

        {(isEditing || line.sellPrice != null) && (() => {
          const qty = line.qty || 0;
          const cost = line.unitCost || 0;
          const sell = line.sellPrice ?? 0;
          const revenue = qty * sell;
          const profit = qty * (sell - cost);
          const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
          const lossy = sell > 0 && sell < cost;
          return (
            <div
              style={{
                display: 'flex', flexWrap: 'wrap', gap: 14, rowGap: 6,
                padding: '10px 12px', marginTop: 8,
                background: 'var(--bg-soft)', border: '1px solid var(--border)',
                borderRadius: 10, fontSize: 12, color: 'var(--fg-subtle)',
              }}
            >
              <span>{t('revenue')} <span className="mono" style={{ color: 'var(--fg)', fontWeight: 600 }}>{fmtUSD(revenue, locale)}</span></span>
              <span>{t('profit')} <span className="mono" style={{ color: profit >= 0 ? 'var(--pos)' : 'var(--warn)', fontWeight: 600 }}>{fmtUSD(profit, locale)}</span></span>
              <span>{t('margin')} <span className="mono" style={{ color: 'var(--fg)', fontWeight: 600 }}>{margin.toFixed(1)}%</span></span>
              {lossy && <span style={{ color: 'var(--warn)', fontWeight: 600 }}>⚠ {t('drawerLossyWarn')}</span>}
            </div>
          );
        })()}
      </div>

      <div className={'ph-action-bar' + (canAddAnother ? ' stacked' : '')}>
        {canAddAnother && (
          <button
            type="button"
            className="ph-btn"
            style={{ flex: '0 0 auto', height: 44 }}
            disabled={saving}
            onClick={() => { if (!saving) { addAnother.current = true; attemptSave(); } }}
          >
            <Icon name="plus" size={15} /> {t('phSaveAddAnother', { cat: category })}
          </button>
        )}
        <div className="ph-action-row">
          <button className="ph-btn ghost" onClick={leave}>{t('cancel')}</button>
          <button className="ph-btn dark" disabled={saving} onClick={() => { if (!saving) { addAnother.current = false; attemptSave(); } }}>
            <Icon name="check" size={16} /> {isEditing ? t('saveChanges') : (isFirst ? t('addToOrder') : t('addItem'))}
          </button>
        </div>
      </div>
      {serialIssues && (
        <SerialCheckDialog issues={serialIssues} onClose={() => setSerialIssues(null)} />
      )}
      {snScanOpen && (
        <SnScanner
          aiRead
          existing={parseSerials(line.serialNumber)}
          onDone={scannedSns => {
            setSnScanOpen(false);
            if (!scannedSns.length) return;
            set('serialNumber', addSerials(line.serialNumber, scannedSns.join('\n')));
          }}
        />
      )}
      {brandDialog && (
        <BrandConfirmDialog
          photoUrl={showThumb ? scanUrl : null}
          aiRead={aiBrandRead || null}
          brand={line.brand}
          onConfirm={b => { set('brand', b); setBrandConfirmed(true); setBrandDialog(false); }}
          onRetake={() => { setBrandDialog(false); onRescan(line); }}
          retakeLabel={t('brandConfirmRetake')}
          onCancel={() => setBrandDialog(false)}
        />
      )}
      {partDialog && (
        <RamPartMismatchDialog
          line={{ ...line, category }}
          onUse={patch => {
            for (const [k, v] of Object.entries(patch)) set(k as keyof DraftLine, v);
            setPartDialog(false);
          }}
          onUsePart={v => { set('partNumber', v); setPartDialog(false); }}
          onKeep={() => {
            const key = partQuestionKey({ ...line, category });
            setPartKept(key);
            setPartDialog(false);
            attemptSave(key);
          }}
          onCancel={() => setPartDialog(false)}
        />
      )}
      {pnGen && (
        <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) setPnGen(null); }}>
          <div className="modal-shell" style={{ maxWidth: 360 }} onClick={e => e.stopPropagation()}>
            <div className="modal-head">
              <div className="modal-title">{t('pnConfirmTitle')}</div>
              <div className="modal-sub">{t('pnConfirmSubOne')}</div>
            </div>
            <div className="modal-body">
              <div className="mono" style={{ fontWeight: 600, fontSize: 15, textAlign: 'center', padding: '4px 0' }}>{pnGen}</div>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setPnGen(null)}>{t('pnConfirmEdit')}</button>
              <button className="btn accent" onClick={() => { persist(pnGen); setPnGen(null); }}>{t('pnConfirmUse')}</button>
            </div>
          </div>
        </div>
      )}
      {lightbox && scanUrl && (
        <ImageLightbox url={scanUrl} alt={t('aiPhotoLabel')} onClose={() => setLightbox(false)} />
      )}
    </div>
  );
}
