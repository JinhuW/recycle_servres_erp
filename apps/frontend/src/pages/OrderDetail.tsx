import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Icon } from '../components/Icon';
import { PhSheet } from '../components/PhSheet';
import { PhHeader } from '../components/PhHeader';
import { SoldBadge } from '../components/SoldBadge';
import { ImageLightbox } from '../components/ImageLightbox';
import { OrderActivityLog } from '../components/OrderActivityLog';
import { PhFold, type PhFoldMark } from '../components/PhFold';
import { PhActionsSection } from '../components/PhActions';
import { PhCommissionFields, PhCommissionSheet } from '../components/PhCommissionSheet';
import { RevertNoticeDialog } from '../components/RevertNoticeDialog';
import { useManagerTakeover } from '../components/ManagerTakeoverDialog';
import { StatusChangeDialog } from '../components/StatusChangeDialog';
import { PhHandoffSheet } from '../components/PhHandoffSheet';
import { ZeroCostConfirmDialog } from '../components/ZeroCostConfirmDialog';
import { UncountedApproveDialog } from '../components/UncountedApproveDialog';
import { CommissionUnpaidNotice } from '../components/CommissionUnpaidNotice';
import { zeroCostLines } from '../lib/lineRequirements';
import { PhScrollJump } from '../components/PhScrollJump';
import { AttachmentChip } from '../components/AttachmentChip';
import { AttachmentDropzone } from '../components/AttachmentDropzone';
import { useCan } from '../lib/access';
import { useT } from '../lib/i18n';
import { useAuth } from '../lib/auth';
import { useEffectiveUser } from '../lib/tweaks';
import { api, deleteOrder, archiveOrder, unarchiveOrder, followLineTotal } from '../lib/api';
import { readArchiveConflict, type ArchiveConflict } from '../lib/archiveConflict';
import { ArchiveConflictList } from '../components/ArchiveConflictList';
import { matchPurchaseOrder, navigate, poProductsPath, type PoScreen } from '../lib/route';
import { confirmDiscard, useUnsavedGuard } from '../lib/unsavedGuard';
import { OrderProductsBody, itemLabel } from './OrderProductsBody';
import { handleFetchError, showErrorDialog } from '../lib/errorToast';
import { fmtUSD, fmtUSD0 } from '../lib/format';
import { productCount } from '../lib/productNo';
import { costPayerLabel, profitTone } from '../lib/orderPresentation';
import { costPayerDraft, payerAfterOwnerChange, payerChoices } from '../lib/poFacets';
import { useManagerOptions, useMembers } from '../lib/useManagers';
import { isPricedSellPrice } from '@recycle-erp/shared';
import { derivePoPermissions, type TakeoverAnswer } from '../lib/poPermissions';
import { poEffectiveCost, parseFeeInput, rateEq, readStoredGoodsTotal } from '../lib/poTotals';
import type { HandoffDelivery, HandoffMethod } from '../lib/handoff';
import { NEED_SHORT_KEY, poReadiness } from '../lib/poReadiness';
import { resolveTracking } from '../lib/useTrackingInput';
import { CARRIERS, type Carrier } from '../lib/carrierDetect';
import { PACKAGE_SOURCES, packageSourceLabelKey, type PackageSource } from '../lib/packageSource';
import { FMT_HINT_KEY } from '../lib/useAddPackageForm';
import { refreshPackage } from '../lib/packages';
import { lookbackFacts, type StageId } from '../lib/orderLookback';
import { LIFECYCLE_LABEL, poStageName, poStatusLabel } from '../lib/orderPresentation';
import { checkProgress, readStageMoved, type ChecksResponse } from '../lib/boxCheck';
import { PackageJourney } from './desktop/PackageJourney';
import { PhAccountingSection } from '../components/PhAccountingSection';
import { PhAccountingSheet } from '../components/PhAccountingSheet';
import type { EntryPreset } from '../lib/accountingForm';
import { fmtDate } from '../lib/format';
import { useOrderEvents } from '../lib/useOrderEvents';
import { ApiError } from '../lib/api';
import { usePaymentProof, type ProofAttachment } from '../lib/usePaymentProof';
import { PaymentFields } from '../components/PaymentFields';
import { CommissionDoneAsk, CommissionPaidByConfirm, CommissionPaymentFields, type CommissionShots } from '../components/CommissionPaymentFields';
import { RolePreviewBanner } from '../components/RolePreviewBanner';
import { useCommissionPayments } from '../lib/useCommissionPayments';
import { useCommissionPaidBy } from '../lib/useCommissionPaidBy';
import {
  ORDER_STATUSES, statusTone,
} from '../lib/status';
import { addableCategories, categoryTone } from '../lib/lookups';
import type { Category, Order, Warehouse } from '../lib/types';
import { loadWarehouses } from '../lib/warehouses';
import { pricedTotals } from '../lib/lineGroups';

/**
 * The order-level edits in flight on this screen. They live in the shell, not
 * here: opening a line form unmounts this component, and a fee typed for the
 * very line being added must not go with it. `version` is the server state
 * they were made against — edits are dropped once the server moves on.
 */
export type OrderMetaDraft = {
  version: string;
  warehouseId: string;
  payment: 'company' | 'self';
  // The person on a self-paid order; null keeps the record (or names the owner).
  paidByUserId: string | null;
  paymentMethod: HandoffMethod | null;
  paypalTxnId: string;
  notes: string;
  fees: { amount: string; note: string };
  // The hand-off facts, the Delivery fold's to edit until Ready to Pay. The
  // tracking number is kept raw with its manual carrier pick; the carrier is
  // derived the way the checkpoint derives it (lib/useTrackingInput.ts).
  source: PackageSource | null;
  delivery: HandoffDelivery | null;
  byUserId: string;
  tracking: { raw: string; pick: Carrier | null };
  // The Commission fold's, a manager's to edit until Ready to Pay. The rate
  // is kept as the typed percentage; '' is "no rate", saved as null.
  ownerId: string;
  commissionPct: string;
};

/**
 * Where the products screen opens after a trip into the line form: on the line
 * that was edited, or — `lineId: null`, a line being added — at the bottom,
 * where the new one lands. Absent, the screen opens at the top.
 */
export type ProductsLanding = { orderId: string; lineId: string | null };

type FoldId = 'delivery' | 'payment' | 'commission' | 'notes' | 'actions' | 'activity';
// The fold a stage is about; the others start closed.
const STAGE_FOLD: Record<string, FoldId> = { 'In Transit': 'delivery', 'Ready to Pay': 'commission' };
const NO_MANAGERS: { id: string; name: string }[] = [];

type Props = {
  order: Order;
  /**
   * Which of the PO's two phone screens to show. One instance renders both
   * — the shell keeps the element in place across the switch — so the order
   * copy, the unsaved fields and the once-per-visit revert warning carry
   * over instead of each screen starting from a stale prop.
   */
  section: PoScreen;
  /** Unsaved order-level edits carried across trips into the line form. */
  meta: OrderMetaDraft | null;
  onMetaChange: Dispatch<SetStateAction<OrderMetaDraft | null>>;
  onCancel: () => void;
  onSaved: (msg: string) => void;
  onDeleted: () => void;
  /** Opens the line form on an existing line. Returns here when it closes. */
  onEditLine: (order: Order, idx: number) => void;
  onAddLine: (order: Order, cat: Category) => void;
  /** Set when the screen is coming back from the line form; used once. */
  landing: ProductsLanding | null;
  onLanded: () => void;
};

export function OrderDetail({
  order: initialOrder, section, meta: metaDraft, onMetaChange,
  onCancel, onSaved, onDeleted, onEditLine, onAddLine, landing, onLanded,
}: Props) {
  const { t, locale } = useT();
  const { user } = useAuth();
  const [order, setOrder] = useState<Order>(initialOrder);
  useEffect(() => { setOrder(initialOrder); }, [initialOrder]);

  const isPurchaser = user?.role !== 'manager';
  // The final-sell row follows the role-preview tweak, like the API does.
  const showFinalSell = useEffectiveUser()?.role === 'manager';
  // The managers' RMB book shows on the same terms as the final sell price.
  const showAccounting = showFinalSell;
  // Opened from a fold; the sheet itself sits at the screen's root.
  const [acctPreset, setAcctPreset] = useState<EntryPreset | null>(null);
  const [acctVersion, setAcctVersion] = useState(0);
  // Edit rights, the same rule the desktop editor uses (lib/poPermissions.ts).
  const {
    effectiveStatus, isArchived, orderLocked, canEditOrder, revertOnSave,
    canDelete, isOwnerOrManager, canAnnotate,
  } = derivePoPermissions({ isPurchaser, userId: user?.id, order });

  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const metaAtts = (k: string) => order.statusMeta?.[k]?.attachments ?? [];
  // What the server says the order's meta is, as one comparable string. The
  // backend rebuilds `statusMeta` as a fresh object on every response, so its
  // identity changes when nothing did — keying anything on it wiped the fields
  // the user was typing into on every refetch.
  const serverVersion = JSON.stringify([
    order.id,
    order.warehouse?.id ?? '',
    order.payment,
    order.paidBy?.id ?? '',
    order.paymentMethod ?? '',
    order.paypalTxnId ?? '',
    order.notes ?? '',
    order.otherFees,
    order.otherFeesNote ?? '',
    order.source ?? '',
    order.handoffMethod ?? '',
    order.handoffBy?.id ?? '',
    order.package?.trackingNumber ?? '',
    order.userId,
    order.commissionRate ?? '',
    ...metaAtts('Submission').map(a => a.id),
    ...metaAtts('Payment').map(a => a.id),
    ...metaAtts('Commission').map(a => a.id),
  ]);
  // Edits made against an older server state are stale: the order moved on, so
  // the fields show what it now holds.
  const currentMeta = (draft: OrderMetaDraft | null): OrderMetaDraft =>
    draft?.version === serverVersion ? draft : {
      version: serverVersion,
      warehouseId: order.warehouse?.id ?? '',
      payment: order.payment,
      paidByUserId: order.paidBy?.id ?? null,
      paymentMethod: order.paymentMethod ?? null,
      paypalTxnId: order.paypalTxnId ?? '',
      notes: order.notes ?? '',
      fees: {
        amount: order.otherFees ? order.otherFees.toFixed(2) : '',
        note: order.otherFeesNote ?? '',
      },
      source: order.source ?? null,
      delivery: order.handoffMethod ?? null,
      byUserId: order.handoffBy?.id ?? '',
      tracking: {
        raw: order.handoffMethod === 'label' ? order.package?.trackingNumber ?? '' : '',
        pick: order.handoffMethod === 'label' ? (order.package?.carrier as Carrier | undefined) ?? null : null,
      },
      ownerId: order.userId,
      commissionPct: order.commissionRate != null ? String(+(order.commissionRate * 100).toFixed(2)) : '',
    };
  const meta = currentMeta(metaDraft);
  const { warehouseId, payment, paidByUserId, paymentMethod, paypalTxnId, notes, fees, source, delivery, byUserId, ownerId, commissionPct } = meta;
  const tracking = resolveTracking(meta.tracking.raw, meta.tracking.pick);
  // Merged into the draft as it stands, not the one this render saw: the
  // PayPal screenshot scan writes its id seconds later, and notes typed in
  // the meantime would otherwise be reverted by it.
  const setMeta = (patch: Partial<OrderMetaDraft>) =>
    onMetaChange(prev => ({ ...currentMeta(prev), ...patch }));
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  // Which lines have their whole photo row open. Collapsed, a line shows the
  // first few and says how many more there are.
  const [expandedPhotos, setExpandedPhotos] = useState<ReadonlySet<string>>(() => new Set());
  const [removingLineId, setRemovingLineId] = useState<string | null>(null);
  const productsScrollRef = useRef<HTMLDivElement>(null);
  const productsContentRef = useRef<HTMLDivElement>(null);
  // The line form unmounts this screen, so every return from it is a fresh
  // mount that would open at the top — a purchaser scanning stick after stick
  // scrolled down to each new line by hand. Instant, not the container's CSS
  // smooth scroll: the trip down from the top is not something to watch. Used
  // up even when it can't scroll, so it never reaches a later visit by link.
  useLayoutEffect(() => {
    if (!landing) return;
    const el = productsScrollRef.current;
    if (section === 'products' && el) {
      const line = landing.lineId ? document.getElementById('ph-line-' + landing.lineId) : null;
      if (line) line.scrollIntoView({ block: 'center', behavior: 'instant' });
      else el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
    }
    onLanded();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landing, section]);
  // Holds the answer callback while the "this returns the order to Draft"
  // warning is up; acknowledging once covers the rest of the visit.
  const [revertConfirm, setRevertConfirm] = useState<((ok: boolean) => void) | null>(null);
  const [revertAcked, setRevertAcked] = useState(false);
  const [pendingRevert, setPendingRevert] = useState(initialOrder.pendingRevert ?? []);
  // MobileApp swaps one order for another in place rather than remounting this
  // screen, so seeding from the initial prop alone leaves order A's change set
  // on screen under order B — and "Got it" then acks B, clearing changes nobody
  // read. The revert acknowledgement is per-visit and doesn't carry over either.
  useEffect(() => {
    setPendingRevert(initialOrder.pendingRevert ?? []);
    setRevertAcked(false);
  }, [initialOrder]);
  const [saving, setSaving] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [doneDialogOpen, setDoneDialogOpen] = useState(false);
  const [doneAsk, setDoneAsk] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [zeroCostAsk, setZeroCostAsk] = useState<ReadonlyArray<Order['lines'][number]> | null>(null);
  const [zeroCostConfirmed, setZeroCostConfirmed] = useState(false);
  const [commissionOpen, setCommissionOpen] = useState(false);
  // The box check as it stood when the sheet was asked for: the sheet reads it
  // back, and fewer ticked than products asks first.
  const [boxProgress, setBoxProgress] = useState<{ checked: number; total: number } | null>(null);
  const [uncountedAsk, setUncountedAsk] = useState(false);
  const takeover = useManagerTakeover();
  // The mover's answer to the takeover question, carried through the
  // commission sheet or the Done dialog to the move it confirms. Cleared when
  // either closes, so it never rides on a later move.
  const [takeoverAnswer, setTakeoverAnswer] = useState<TakeoverAnswer | null>(null);
  const [activityRefreshKey, setActivityRefreshKey] = useState(0);
  const [showDelete, setShowDelete] = useState(false);
  const [typedId, setTypedId] = useState('');
  const [deleting, setDeleting] = useState(false);
  // The payment proof — chat (Submission), cash screenshot (Payment) and
  // commission screenshot (Commission) attachments plus the PayPal scan —
  // shared with the hand-off sheet.
  const proof = usePaymentProof({
    orderId: order.id,
    chatAtts: metaAtts('Submission'),
    proofAtts: metaAtts('Payment'),
    commissionAtts: metaAtts('Commission'),
    setTxnId: v => setMeta({ paypalTxnId: v }),
  });
  const submissionAtts = proof.chatAtts;
  // The commission screenshot as the fold and the Done dialog both see it —
  // one store, so a file attached in either shows in the other. Writes
  // through, so it sits outside the meta draft and its dirty flags.
  const commissionShots: CommissionShots = {
    atts: proof.commissionAtts,
    uploading: proof.commissionUploading,
    // The server names the uploader when nobody is on file; anyone else on
    // file is offered to them through the confirm.
    add: files => void proof.addCommissionFiles(files).then((p) => {
      if (p !== undefined) commissionPaidBy.adopt(p);
      setActivityRefreshKey(k => k + 1);
    }),
    remove: att => void proof.removeCommissionAtt(att).then(() => setActivityRefreshKey(k => k + 1)),
  };

  // Archive (mobile): owner-or-manager, non-Draft. No type-to-confirm —
  // archive is reversible so we keep the gesture short, matching the
  // platform's "one tap, one sheet" rhythm.
  // Mirrors the backend: a reverted order is a Draft that HAS been submitted,
  // and Delete refuses exactly those — so Archive has to take it, or the order
  // offers neither. Unarchiving is always available once archived.
  const canArchive = isOwnerOrManager
    && (isArchived || effectiveStatus !== 'Draft' || !!order.everSubmitted);
  const [showArchive, setShowArchive] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // The archive endpoint's answer when stock sits on open sell orders: the
  // modal turns into that question until the user confirms or cancels.
  const [archiveConflict, setArchiveConflict] = useState<ArchiveConflict | null>(null);

  // Re-read the evidence list when the server's own version of it moves —
  // never on a mere refetch that returned the same thing.
  useEffect(() => {
    proof.sync(
      metaAtts('Submission'),
      metaAtts('Payment'),
      metaAtts('Commission'),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverVersion]);

  useEffect(() => {
    let alive = true;
    loadWarehouses()
      .then(items => { if (alive) setWarehouses(items); })
      .catch(handleFetchError);
    return () => { alive = false; };
  }, []);
  // Every role may pick a collector or a payer from the names list.
  const memberNames = useMembers();
  // Who the Cost Payment fold's Paid by may name: the managers, the owner the
  // PO will have, the record.
  const payers = payerChoices(
    memberNames,
    { id: ownerId, name: memberNames.find(m => m.id === ownerId)?.name ?? order.userName ?? order.userId },
    order.paidBy ?? null, ownerId !== order.userId ? order.userId : undefined,
  );
  const payerDraft = costPayerDraft({ payment, paidByUserId }, { ownerId, paidBy: order.paidBy ?? null }, payers);
  // A payer that named the old owner follows the PO to the new one, as the
  // server moves it on save.
  const pickOwner = (id: string) => setMeta({
    ownerId: id, ...(payment === 'self' ? { paidByUserId: payerAfterOwnerChange(paidByUserId, ownerId, id) } : {}),
  });
  // Only a manager handles the commission money, and picks who paid it.
  const managers = useManagerOptions();
  const canView = useCan();
  const commissionPayments = useCommissionPayments(order.id, !isPurchaser, {
    previewing: !!user?.preview, readable: canView('rmb.view') && canView('payments.view'),
  });
  const commissionPaidBy = useCommissionPaidBy({
    orderId: order.id,
    paidBy: order.commissionPaidBy ?? null,
    managers: isPurchaser ? NO_MANAGERS : managers,
    me: user ? { id: user.id, name: user.name } : null,
    onMutated: () => setActivityRefreshKey(k => k + 1),
  });

  const totals = useMemo(() => {
    let qty = 0, cost = 0, margin = 0;
    for (const l of order.lines) {
      qty += l.qty;
      cost += l.qty * l.unitCost;
      // Summed per line rather than taken as pricedTotals' revenue − cost: the
      // two round differently in floating point.
      if (isPricedSellPrice(l.sellPrice)) margin += l.qty * (Number(l.sellPrice) - l.unitCost);
    }
    // Priced lines only, the way the PO list's Profit column counts it.
    const priced = pricedTotals(order.lines);
    return { qty, cost, margin, revenue: priced.revenue, priced: priced.count };
  }, [order.lines]);

  // Reads the fee being typed, not the saved one, so the total tracks the box.
  const feesValue = parseFeeInput(fees.amount);
  const cost = poEffectiveCost({
    lineSubtotal: totals.cost,
    totalCostOverride: order.totalCost,
    otherFees: feesValue,
  });

  const notesDirty = (notes || '') !== (order.notes || '');
  const warehouseDirty = (warehouseId || '') !== (order.warehouse?.id ?? '');
  const paymentDirty = payment !== order.payment;
  // Only a company order carries a method; the server clears it on a flip to
  // self, so the local value is not a change until the order is company again.
  const methodDirty = payment === 'company' && paymentMethod !== (order.paymentMethod ?? null);
  // Same for the payer: only a self-paid order names one.
  const payerDirty = payerDraft.dirty;
  const paypalDirty = paypalTxnId !== (order.paypalTxnId ?? '');
  const feesDirty =
    feesValue !== (order.otherFees ?? 0) ||
    (fees.note.trim() || null) !== (order.otherFeesNote || null);
  const sourceDirty = (source ?? '') !== (order.source ?? '');
  const deliveryDirty = (delivery ?? '') !== (order.handoffMethod ?? '');
  const byUserDirty = delivery === 'pickup' && byUserId !== (order.handoffBy?.id ?? '');
  const trackingDirty = delivery === 'label' && tracking.tn !== ''
    && (tracking.tn !== (order.package?.trackingNumber ?? '') || (tracking.carrier ?? '') !== (order.package?.carrier ?? ''));
  // A number the page cannot send yet — bad shape, or an ambiguous one with
  // no carrier picked. Save must not report success and drop it on the floor.
  const trackingIncomplete = trackingDirty && (!tracking.valid || !tracking.carrier);
  const facts = sourceDirty || deliveryDirty || byUserDirty || trackingDirty;
  // Manager-only fields; a purchaser's copy never counts as a change. A
  // blank rate and a saved null are the same thing, as on the desktop page,
  // and the rate is compared in basis points as there too.
  const ownerDirty = !isPurchaser && ownerId !== order.userId;
  const parsedPct = commissionPct.trim() === '' ? null : Number(commissionPct);
  const commissionRateValue = parsedPct === null || !Number.isFinite(parsedPct) ? null : parsedPct / 100;
  const commissionDirty = !isPurchaser && (parsedPct === null || Number.isFinite(parsedPct))
    && !rateEq(commissionRateValue ?? 0, order.commissionRate ?? 0);
  const commission = ownerDirty || commissionDirty;
  const dirty = notesDirty || warehouseDirty || paymentDirty || methodDirty || payerDirty || paypalDirty || feesDirty || facts || commission;
  // The order and its products screen are one instance, so moving between
  // them keeps the edits; anywhere else asks first.
  useUnsavedGuard(dirty, (p) => matchPurchaseOrder(p)?.id === order.id);
  // The products screen backs out to the order, which keeps the edits; the
  // order backs out to the list, which doesn't.
  const leave = async () => {
    if (section === 'info' && !(await confirmDiscard())) return;
    onCancel();
  };

  // The server's verdict when it sends one: these lines carry what is left,
  // and the verdict is on what was bought (see the desktop editor).
  const goodsNegotiated = order.goodsFollowsLines !== undefined
    ? !order.goodsFollowsLines
    : readStoredGoodsTotal(order.totalCost, totals.cost).negotiated;
  const [followingLines, setFollowingLines] = useState(false);
  const followLines = async () => {
    setFollowingLines(true);
    try {
      await followLineTotal(order.id);
      await refetchOrder();
    } catch (e) {
      handleFetchError(e);
    } finally {
      setFollowingLines(false);
    }
  };

  const refetchOrder = async () => {
    try {
      const r = await api.get<{ order: Order }>(`/api/orders/${order.id}`);
      setOrder(r.order);
    } catch (e) {
      // Refetch is best-effort after a save; the save toast already confirmed
      // the write succeeded. Surface refetch failures so the user knows the
      // on-screen state may be stale.
      handleFetchError(e);
    }
  };

  // A purchaser's first write to a submitted order costs it the stage. Ask
  // once per visit, then let the rest of the visit through.
  const askRevert = (): Promise<boolean> => {
    if (!revertOnSave || revertAcked) return Promise.resolve(true);
    return new Promise<boolean>(resolve => {
      setRevertConfirm(() => (ok: boolean) => {
        setRevertConfirm(null);
        if (ok) setRevertAcked(true);
        resolve(ok);
      });
    });
  };

  // The line editor is a different screen and writes straight through when it
  // saves, so the warning has to happen here — before the purchaser starts.
  // Nothing on the capture side has a dialog to raise.
  const editLine = async (i: number) => {
    if (!(await askRevert())) return;
    onEditLine(order, i);
  };
  const addLine = async (cat: Category) => {
    if (!(await askRevert())) return;
    onAddLine(order, cat);
  };

  const save = async () => {
    if (!canAnnotate) return;
    if (trackingIncomplete) {
      showErrorDialog(t(tracking.valid ? 'hoNeedCarrier' : 'hoNeedTracking'), undefined, t('errCantSaveTitle'));
      return;
    }
    // A note is not a change to the order itself and leaves the stage alone.
    // The same keys the backend treats as material (MATERIAL_PATCH_KEYS);
    // commission and owner are a manager's, and never cost the stage.
    const material = warehouseDirty || paymentDirty || methodDirty || payerDirty || paypalDirty || feesDirty || facts;
    if (material && !(await askRevert())) return;
    setSaving(true);
    try {
      // Only what changed. Sending a field the user didn't touch is how the
      // old review screen wrote its blank defaults over a saved order; past
      // the purchaser's edit window it would also trip the backend's 403,
      // since only the note stays theirs to change.
      // No totalCost: the goods figure is derived from the lines.
      await api.patch(`/api/orders/${order.id}`, canEditOrder ? {
        notes:         notesDirty     ? notes                       : undefined,
        warehouseId:   warehouseDirty ? (warehouseId || null)       : undefined,
        payment:       paymentDirty   ? payment                     : undefined,
        paymentMethod: methodDirty    ? paymentMethod               : undefined,
        paidByUserId:  payerDirty     ? paidByUserId                : undefined,
        paypalTxnId:   paypalDirty    ? (paypalTxnId || null)       : undefined,
        otherFees:     feesDirty      ? feesValue                   : undefined,
        otherFeesNote: feesDirty      ? (fees.note.trim() || null)  : undefined,
        source:        sourceDirty    ? source                      : undefined,
        handoffMethod: deliveryDirty  ? delivery                    : undefined,
        handoffBy:     byUserDirty || (deliveryDirty && delivery === 'pickup') ? (byUserId || null) : undefined,
        ...(trackingDirty && tracking.carrier
          ? { trackingNumber: tracking.tn, carrier: tracking.carrier }
          : {}),
        onBehalfOfUserId: ownerDirty ? ownerId : undefined,
        commissionRate: commissionDirty ? commissionRateValue : undefined,
      } : { notes });
      await refetchOrder();
      setActivityRefreshKey(k => k + 1);
      onSaved(t('savedShort'));
    } catch (e) {
      showErrorDialog(e instanceof Error ? e.message : t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  // Line removal commits immediately — there is no Submit step on an order
  // that already exists. The backend 409s when a sell order has claimed the
  // line, which is the one case the user needs told about.
  const removeLine = async (lineId: string) => {
    setRemovingLineId(null);
    if (!(await askRevert())) return;
    try {
      await api.patch(`/api/orders/${order.id}`, { removeLineIds: [lineId] });
      await refetchOrder();
      setActivityRefreshKey(k => k + 1);
      onSaved(t('lineRemoved'));
    } catch (e) {
      handleFetchError(e);
    }
  };

  // Submitting is the purchaser's one stage move — everything past it belongs
  // to any manager, and the backend rejects the rest from them anyway.
  const nextStatus: string | null = (() => {
    if (isArchived) return null;
    if (effectiveStatus === 'Draft') return 'In Transit';
    if (isPurchaser) return null;
    const i = ORDER_STATUSES.indexOf(effectiveStatus as typeof ORDER_STATUSES[number]);
    return i >= 0 ? ORDER_STATUSES[i + 1] ?? null : null;
  })();
  const canAdvance = !!nextStatus && !advancing && !saving;
  const advanceLabel = advancing ? t('advancing')
    : nextStatus === 'Done' ? t('lifecycleMarkDone')
    : nextStatus === 'Ready to Pay' ? t('lifecycleMarkReadyToPay')
    : t('lifecycleAdvance', { status: nextStatus ?? '' });

  // The move is relative — "the next stage" — so it names the stage this page
  // shows: from a stale page it would otherwise step a PO one past where the
  // server has it, skipping the sheet or dialog that stage asks for.
  const advanceFromHere = (answer: TakeoverAnswer) =>
    takeover.advance(order, { fromStage: order.lifecycle }, answer);
  const advanceFailed = (e: unknown) => {
    const now = readStageMoved(e);
    if (now !== null) showErrorDialog(t('poStageMovedReload', { id: order.id, s: poStageName(now, t) }));
    else showErrorDialog(e instanceof Error ? e.message : t('advanceFailed'));
  };

  const doAdvance = async (answer: TakeoverAnswer) => {
    setAdvancing(true);
    try {
      if (await advanceFromHere(answer)) {
        await refetchOrder();
        setActivityRefreshKey(k => k + 1);
      }
    } catch (e) {
      advanceFailed(e);
      if (readStageMoved(e) !== null) await refetchOrder();
    } finally {
      setAdvancing(false);
      setTakeoverAnswer(null);
    }
  };

  const advance = async () => {
    if (!canAdvance) return;
    // Named before the save-first dialog, or the user is sent to Save only to
    // be told the same thing there.
    if (trackingIncomplete) {
      showErrorDialog(t(tracking.valid ? 'hoNeedCarrier' : 'hoNeedTracking'), undefined, t('errCantSubmitTitle'));
      return;
    }
    // Every move refetches the order, and a refetch that changes the server
    // version rebuilds the draft from it — so anything typed but not saved
    // would vanish. Save first, as the desktop's hand-off asks (past Draft the
    // desktop saves the edits along with the move: its plain Save leaves the
    // PO). The commission sheet writes its own two fields, so those alone do
    // not hold it.
    const unsavedOutsideSheet = notesDirty || warehouseDirty || paymentDirty || methodDirty || payerDirty || paypalDirty || feesDirty || facts;
    const unsaved = nextStatus === 'Ready to Pay' ? unsavedOutsideSheet : dirty;
    // Leaving Draft is the hand-off sheet's job: how the goods get here and
    // who paid, saved and advanced in one call. It is seeded from the saved
    // order — which, once the page is clean, is what is on screen.
    if (effectiveStatus === 'Draft') {
      if (dirty) { showErrorDialog(t('hoSaveFirst')); return; }
      // The cost lives on this page, not in the sheet, so it is asked about
      // here; the server holds a $0 PO to the same answer. Only on the first
      // submission: a PO an edit sent back to Draft re-submits as it was
      // accepted. A negotiated lot price is what those $0 lines cost.
      const zero = order.everSubmitted ? [] : zeroCostLines(order.lines);
      if (!(cost.goods > 0) && !order.everSubmitted && zero.length === 0) {
        showErrorDialog(t('poCostRequired'), undefined, t('errCantSubmitTitle'));
        return;
      }
      setZeroCostConfirmed(false);
      if (zero.length > 0 && !(goodsNegotiated && cost.goods > 0)) { setZeroCostAsk(zero); return; }
      setHandoffOpen(true);
      return;
    }
    if (unsaved) { showErrorDialog(t('phSaveFirst')); return; }
    // Asked before the sheets, so the manager knows whose order it is before
    // confirming anything on it.
    const answer = await takeover.ask(order);
    if (answer === null) return;
    // Ready to Pay fixes the commission, so the manager confirms it on the
    // way in — the sheet saves the fields and then advances.
    if (nextStatus === 'Ready to Pay') {
      let progress: { checked: number; total: number };
      try {
        progress = checkProgress(order.lines, (await api.get<ChecksResponse>(`/api/orders/${order.id}/checks`)).lines);
      } catch (e) { handleFetchError(e); return; }
      setBoxProgress(progress);
      setTakeoverAnswer(answer);
      if (progress.checked < progress.total) setUncountedAsk(true);
      else setCommissionOpen(true);
      return;
    }
    // A linked payment or legacy screenshot settles the evidence prompt.
    if (nextStatus === 'Done' && proof.commissionAtts.length === 0) {
      try {
        if (!await commissionPayments.check()) { setTakeoverAnswer(answer); setDoneDialogOpen(true); return; }
      } catch (e) { handleFetchError(e); return; }
    }
    await doAdvance(answer);
  };

  // A commission payment just created is Done's evidence, so the next step is
  // offered on the spot. Only a paid-out entry or settled bank row counts.
  const askDoneAfterCommission = async () => {
    if (nextStatus !== 'Done' || !canAdvance) return;
    try {
      if (await commissionPayments.check()) setDoneAsk(true);
    } catch (e) { handleFetchError(e); }
  };

  // The commission sheet's Confirm: write the fields if they changed, then
  // move the stage. A failed write leaves the sheet up with the error.
  const confirmCommission = async () => {
    // Set whenever the sheet is open: it is only opened after the question.
    if (!takeoverAnswer) return;
    setAdvancing(true);
    let wrote = false;
    try {
      if (commission) {
        await api.patch(`/api/orders/${order.id}`, {
          onBehalfOfUserId: ownerDirty ? ownerId : undefined,
          commissionRate: commissionDirty ? commissionRateValue : undefined,
        });
        wrote = true;
      }
      // A second question cancelled leaves the sheet up; its fields are saved.
      if (!(await advanceFromHere(takeoverAnswer))) return;
      setCommissionOpen(false);
      setTakeoverAnswer(null);
      await refetchOrder();
      setActivityRefreshKey(k => k + 1);
    } catch (e) {
      advanceFailed(e);
      // The fields may have landed before the move failed, and the order may
      // have moved: either way the page's copy is behind.
      if (wrote || readStageMoved(e) !== null) {
        await refetchOrder();
        setActivityRefreshKey(k => k + 1);
      }
      if (readStageMoved(e) !== null) { setCommissionOpen(false); setTakeoverAnswer(null); }
    } finally {
      setAdvancing(false);
    }
  };

  // Uploads through the proof hook; the activity log is nudged here because
  // the hook does not know this page has one.
  const addSubmissionFiles = async (fl: FileList | null) => {
    await proof.addChatFiles(fl);
    setActivityRefreshKey(k => k + 1);
  };
  const removeSubmissionAtt = async (att: ProofAttachment) => {
    await proof.removeChatAtt(att);
    setActivityRefreshKey(k => k + 1);
  };

  const removeDoneAtt = async (attachmentId: string) => {
    try {
      await api.delete(`/api/orders/${order.id}/status-meta/Done/attachments/${attachmentId}`);
      await refetchOrder();
      setActivityRefreshKey(k => k + 1);
    } catch {
      // Chip stays; the next interaction resurfaces the state.
    }
  };

  const doneMeta = order.statusMeta?.['Done'];

  // Products by #, as desktop counts them: a transfer's split is one product.
  const productTotal = productCount(order.lines);
  const itemsUnits = `${productTotal} ${productTotal === 1 ? t('item') : t('items')} · ${totals.qty} ${totals.qty === 1 ? t('unit') : t('units2')}`;
  // The id is the title on both screens: it is what the purchaser searched
  // for and what they will say out loud. The stage sits under it, with
  // "locked" spelled out where the page used to hide the id behind "View
  // order (locked)".
  const headerTitle = section === 'products' ? `${t('products')} · ${order.lines.length}` : order.id;
  const headerSub = section === 'products'
    ? `${order.id} · ${totals.qty} ${totals.qty === 1 ? t('unit') : t('units2')}`
    : orderLocked ? `${poStatusLabel(effectiveStatus, t)} · ${t('poLockedShort')}` : `${poStatusLabel(effectiveStatus, t)} · ${itemsUnits}`;
  const unpricedCount = order.lines.length - totals.priced;

  // What the Delivery fold reads back when closed, and what the readiness
  // row says when it is met.
  const collectorName = memberNames.find(m => m.id === byUserId)?.name ?? order.handoffBy?.name ?? null;
  const whShort = warehouses.find(w => w.id === warehouseId)?.short ?? order.warehouse?.short ?? null;
  const deliverySummary = [
    source ? t(packageSourceLabelKey(source)) : null,
    whShort,
    delivery === 'pickup' ? [t('hoPickup'), collectorName].filter(Boolean).join(' · ')
      : delivery === 'label' ? [tracking.carrier, tracking.tn].filter(Boolean).join(' ') : null,
  ].filter(Boolean).join(' · ') || t('poDeliveryUnset');

  // What still stands between a Draft and Submit, from the one readiness
  // rule every surface shares (lib/poReadiness.ts) so this list, the desktop
  // panel and the checkpoint can never disagree. The sheet's own questions
  // (how the goods arrive) are stubbed as answered here: this screen has no
  // delivery fields yet, so only the products and payment sections can fire.
  // Reads the fields as typed, not as saved.
  const readiness: { key: string; met: boolean; label: string; target: 'products' | 'delivery' | 'payment' }[] =
    effectiveStatus === 'Draft' && !isArchived ? (() => {
      // A screenshot dropped through the proof hook is already on file but
      // `order.blockers` predates it, so the form speaks for the payment
      // section until the next read.
      const proofChanged =
        proof.chatAtts.length !== metaAtts('Submission').length
        || proof.proofAtts.length !== metaAtts('Payment').length;
      const items = poReadiness({
        rules: {
          warehouseId, source, delivery, byUserId, trackingValid: tracking.valid, carrier: tracking.carrier,
          paidBy: payment, method: paymentMethod, txnId: paypalTxnId,
          chatAttachmentCount: proof.chatAtts.length,
          proofAttachmentCount: proof.proofAtts.length,
          saved: order,
        },
        lines: { count: order.lines.length, goods: cost.goods, everSubmitted: order.everSubmitted === true, zeroCost: zeroCostLines(order.lines).length },
        serverBlockers: order.blockers,
        dirty: { delivery: warehouseDirty || facts, payment: paymentDirty || methodDirty || paypalDirty || proofChanged },
      });
      const products = items.find(i => i.tab === 'products')!;
      const deliveryItem = items.find(i => i.tab === 'delivery')!;
      const blockers = new Set(items.find(i => i.tab === 'payment')!.needKeys);
      const rows: typeof readiness = [{
        key: 'products', met: products.ok, target: 'products',
        label: products.ok
          ? `${productTotal} ${productTotal === 1 ? t('item') : t('items')} · ${fmtUSD(cost.goods, locale)}`
          : t(products.needKeys[0]),
      }, {
        key: 'delivery', met: deliveryItem.ok, target: 'delivery',
        label: deliveryItem.ok
          ? deliverySummary
          : t('eoNeeds', { what: deliveryItem.needKeys.map(k => t(NEED_SHORT_KEY[k] ?? k)).join(', ') }),
      }];
      // A rule the saved order is exempt from (pre-cutoff) with nothing on
      // file is neither met nor missing — it has no row.
      const paymentRow = (key: string, metLabel: string | null) => {
        if (blockers.has(key)) rows.push({ key, met: false, target: 'payment', label: t(key) });
        else if (metLabel) rows.push({ key, met: true, target: 'payment', label: metLabel });
        blockers.delete(key);
      };
      const files = (n: number) => n > 0 ? t('poReadyFiles', { n }) : null;
      if (payment === 'company') {
        if (paymentMethod === 'cash') paymentRow('hoNeedCashShot', files(proof.proofAtts.length));
        else paymentRow('poTxnRequired', paypalTxnId.trim() || null);
      } else {
        paymentRow('hoNeedChatShot', files(proof.chatAtts.length));
      }
      // Whatever the server still holds against the payment that no row above
      // names — an id PayPal has not reported, today — is a row too, or the
      // list says ✓ and Confirm ends in a 409.
      for (const key of blockers) rows.push({ key, met: false, target: 'payment', label: t(key) });
      return rows;
    })() : [];
  // Which fold is open. The stage picks one to start with — the twin of the
  // desktop's tab suggestion: Draft opens the first section the hand-off is
  // waiting on, In Transit the shipment's, Ready to Pay the commission it
  // fixed — and picks again when the stage moves. Any fold can still be
  // opened by hand; the suggestion never overrides a toggle already made.
  const stageFold = (): FoldId | null => {
    if (effectiveStatus === 'Draft') {
      const first = readiness.find(r => !r.met && r.target !== 'products')?.target;
      return first === 'delivery' || first === 'payment' ? first : null;
    }
    return STAGE_FOLD[effectiveStatus] ?? null;
  };
  const can = useCan();
  const [openFold, setOpenFold] = useState<FoldId | null>(stageFold);
  const seenStatus = useRef(effectiveStatus);
  useEffect(() => {
    if (seenStatus.current === effectiveStatus) return;
    seenStatus.current = effectiveStatus;
    setOpenFold(stageFold());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveStatus]);
  const toggleFold = (id: FoldId) => setOpenFold(o => o === id ? null : id);
  // A readiness row opens the fold and lands on its first field; the fold
  // has to be open before the scroll can find anything.
  const showFold = (id: FoldId) => {
    setOpenFold(id);
    requestAnimationFrame(() => {
      const el = id === 'payment'
        ? document.getElementById('ph-paidby') ?? document.getElementById('ph-txn')
        : document.getElementById(`ph-fold-${id}`);
      el?.scrollIntoView({ behavior: 'smooth', block: id === 'payment' ? 'center' : 'start' });
    });
  };
  const paymentSummary = payment === 'self'
    ? costPayerLabel({ payment, paidBy: payerDraft.payer }, t, true)
    : [t('payBusinessShort'), paymentMethod === 'cash' ? t('hoMethodCash') : t('hoMethodPaypal'), paypalTxnId.trim() || null]
        .filter(Boolean).join(' · ');
  // The owner select must be able to show the order as-is even when its
  // owner has left the member list, as the desktop's does.
  const ownerOptions = useMemo(() => {
    const opts = [...memberNames];
    if (!opts.some(m => m.id === order.userId)) opts.unshift({ id: order.userId, name: order.userName ?? order.userId });
    return opts;
  }, [memberNames, order.userId, order.userName]);
  const commissionSummary = [
    ownerOptions.find(o => o.id === ownerId)?.name ?? order.userName,
    commissionPct.trim() === '' ? null : `${commissionPct}%`,
    proof.commissionAtts.length > 0 || commissionPayments.hasPayment ? t('cpPaid') : null,
  ].filter(Boolean).join(' · ');
  const notesSummary = [
    notes.trim() ? notes.trim().split('\n')[0] : t('phNoNotes'),
    submissionAtts.length > 0 ? t('poReadyFiles', { n: submissionAtts.length }) : null,
  ].filter(Boolean).join(' · ');
  const commissionMath = {
    selfReimbursed: payerDraft.selfReimbursed,
    reimbursedTo: payerDraft.reimbursedTo,
    revenue: totals.revenue, totalCost: cost.total,
    pricedCount: totals.priced, lineCount: order.lines.length,
  };
  const canEditCommission = !isPurchaser && canEditOrder;
  // The fold marks: amber where the hand-off is still waiting, blue where an
  // edit is unsaved — the desktop tabs' two dots.
  const needs = (id: FoldId) => readiness.some(r => r.target === id && !r.met);
  const markFor = (id: FoldId, isDirty: boolean): PhFoldMark => needs(id) ? 'need' : isDirty ? 'dirty' : null;

  // The enabled set, not the fixed four: a fifth category has to reach the
  // dock too, and a single docked row cannot wrap to hold it.
  const cats = addableCategories();

  const currentIdx = ORDER_STATUSES.indexOf(effectiveStatus as typeof ORDER_STATUSES[number]);
  // The furthest dot this user could reach: purchasers stop at In Transit.
  const canReachIdx = isPurchaser
    ? (effectiveStatus === 'Draft' ? ORDER_STATUSES.indexOf('In Transit') : currentIdx)
    : ORDER_STATUSES.length - 1;
  // A finished dot, tapped, swaps the card's body for what that stage
  // recorded; the stage moving snaps it back.
  const [view, setView] = useState<string | null>(null);
  useEffect(() => { setView(null); }, [effectiveStatus]);
  const viewStageId = view === null ? null
    : (Object.keys(LIFECYCLE_LABEL).find(k => LIFECYCLE_LABEL[k] === view) as StageId | undefined) ?? null;
  const events = useOrderEvents(order.id, activityRefreshKey);
  // The linked box, kept locally so a Refresh replaces it without a refetch.
  const [pkg, setPkg] = useState(order.package ?? null);
  useEffect(() => { setPkg(order.package ?? null); }, [order.package]);
  const [refreshState, setRefreshState] = useState<'idle' | 'busy' | { error: string }>('idle');
  const refreshPkg = async () => {
    if (!pkg) return;
    setRefreshState('busy');
    try {
      const r = await refreshPackage(pkg.id);
      setPkg({ ...pkg, ...r.package, trackingStatus: r.package.trackingStatus ?? pkg.trackingStatus });
      setRefreshState('idle');
    } catch (e) {
      setRefreshState({ error: e instanceof ApiError && e.status === 501 ? e.message : t('poPkgRefreshFailed') });
    }
  };

  return (
    <div className="phone-app">
      <RolePreviewBanner />
      <PhHeader
        title={headerTitle}
        sub={headerSub}
        leading={<button className="ph-icon-btn" onClick={() => { void leave(); }} aria-label={t('back')}><Icon name="chevronLeft" size={16} /></button>}
      />
      {section === 'products' && (
        <>
          {/* The extra 44px under the dock's own clearance is the jump
              button's, which floats above the dock over the list's end. */}
          <div ref={productsScrollRef} className="ph-scroll" style={{ paddingTop: 12, paddingBottom: canEditOrder ? 212 : 154 }}>
            <div ref={productsContentRef}>
              <OrderProductsBody
                order={order}
                canEditOrder={canEditOrder}
                showFinalSell={showFinalSell}
                locale={locale}
                expandedPhotos={expandedPhotos}
                onExpandPhotos={id => setExpandedPhotos(prev => new Set(prev).add(id))}
                onOpenPhoto={setLightboxUrl}
                onEditLine={i => { void editLine(i); }}
                onRemoveLine={setRemovingLineId}
              />
            </div>
          </div>
          <div className="ph-action-bar stacked">
            <PhScrollJump scrollRef={productsScrollRef} contentRef={productsContentRef} />
            {/* One target per category, matching the capture screen. A single
                "Add another" button would put the old category lock back in the
                user's head — the PO is not in a mode. Docked rather than in flow:
                the list it appends to grows every time it is used, so in flow it
                only ever got further away. */}
            {canEditOrder && (
              <div className="ph-add-dock" style={{ gridTemplateColumns: `repeat(${cats.length}, 1fr)` }}>
                {cats.map(cat => (
                  <button
                    key={cat}
                    onClick={() => { void addLine(cat as Category); }}
                    aria-label={t('subAddCatLine', { cat })}
                    style={{
                      height: 44, borderRadius: 12, minWidth: 0,
                      border: '1.5px dashed ' + categoryTone(cat).tone,
                      background: 'var(--bg-elev)', color: categoryTone(cat).strong,
                      fontFamily: 'inherit', fontSize: 12.5, fontWeight: 650,
                      padding: '0 6px', cursor: 'pointer',
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    }}
                  >
                    + {cat}
                  </button>
                ))}
              </div>
            )}
            {/* The goods figure moves as lines are added, so it sits with the
                dock that changes it; fees and the full total stay on the
                order screen where they are typed. */}
            <div className="ph-action-row" style={{ justifyContent: 'space-between', padding: '0 4px' }}>
              <span style={{ fontSize: 11.5, color: 'var(--fg-subtle)' }}>{t('goodsTotal')} · {itemsUnits}</span>
              <span className="mono" style={{ fontSize: 15, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                {fmtUSD(cost.goods, locale)}
              </span>
            </div>
          </div>
        </>
      )}
      {section === 'info' && (
      <>
      <div className="ph-scroll" style={{ paddingBottom: 110 }}>
        {isArchived && (
          <div className="ph-card" style={{
            margin: '10px 12px 0', padding: '10px 12px',
            display: 'flex', alignItems: 'center', gap: 10,
            background: 'oklch(0.97 0.025 295)', borderStyle: 'dashed',
          }}>
            <div style={{
              width: 26, height: 26, borderRadius: 6,
              background: 'oklch(0.92 0.05 295)', color: 'oklch(0.40 0.16 295)',
              display: 'grid', placeItems: 'center', flexShrink: 0,
            }}>
              <Icon name="box" size={13} />
            </div>
            <div style={{ fontSize: 12, color: 'var(--fg-muted)', lineHeight: 1.4 }}>
              <strong style={{ color: 'var(--fg)' }}>{t('orderArchivedBadge')}</strong> {t('orderArchivedRestoreHint')}
            </div>
          </div>
        )}
        <div className="ph-section-h" style={{ paddingTop: 10 }}>
          <span>{t('orderStatus')}</span>
          <SoldBadge sold={order.sold} style={{ textTransform: 'none', letterSpacing: 0 }} />
        </div>

        <div className="ph-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            {ORDER_STATUSES.map((s, i) => {
              const reached = currentIdx >= 0 && i <= currentIdx;
              const active = i === currentIdx;
              const tone = statusTone(s);
              const locked = i > canReachIdx;
              const dotColor = active
                ? `var(--${tone === 'warn' ? 'warn' : tone === 'pos' ? 'pos' : tone === 'info' ? 'info-strong, var(--info)' : tone === 'accent' ? 'accent' : tone === 'cool' ? 'cool' : 'fg'})`
                : reached
                  ? 'var(--fg)'
                  : 'var(--border-strong)';
              const name = poStatusLabel(s, t);
              const canLook = reached && !active;
              // The whole column is the target: a 22px dot alone is too small to
              // hit with a thumb.
              return (
                <div
                  key={s}
                  role={canLook ? 'button' : undefined}
                  tabIndex={canLook ? 0 : undefined}
                  aria-label={canLook ? t('eoLookbackTip', { s: name }) : undefined}
                  onClick={canLook ? () => setView(view === s ? null : s) : active ? () => setView(null) : undefined}
                  onKeyDown={canLook ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setView(view === s ? null : s); } } : undefined}
                  style={{ flex: 1, minHeight: 44, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, position: 'relative', cursor: canLook ? 'pointer' : undefined }}
                >
                  {i > 0 && (
                    <span aria-hidden style={{
                      position: 'absolute', top: 10, right: '50%', width: '100%', height: 2,
                      background: i <= currentIdx ? 'var(--fg)' : 'var(--border)',
                      zIndex: 0,
                    }} />
                  )}
                  <span
                    style={{
                      width: 22, height: 22, borderRadius: '50%',
                      background: reached ? dotColor : 'var(--bg-elev)',
                      border: '2px solid ' + (active ? dotColor : reached ? 'var(--fg)' : 'var(--border-strong)'),
                      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                      color: reached ? 'white' : 'var(--fg-subtle)',
                      fontSize: 10, fontWeight: 700,
                      position: 'relative', zIndex: 1,
                      boxShadow: active ? '0 0 0 3px color-mix(in oklch, ' + dotColor + ' 18%, transparent)'
                        : view === s ? '0 0 0 3px var(--bg-soft), 0 0 0 4px var(--fg)' : 'none',
                    }}
                  >
                    {locked ? <Icon name="lock" size={10} /> : reached && !active ? <Icon name="check" size={10} stroke={3} /> : (i + 1)}
                  </span>
                  <span style={{
                    fontSize: 10.5, fontWeight: active ? 600 : 500,
                    color: active ? 'var(--fg)' : 'var(--fg-subtle)',
                    textAlign: 'center', lineHeight: 1.1,
                  }}>{name}</span>
                </div>
              );
            })}
          </div>

          {view !== null && viewStageId && (
            <div style={{ marginTop: 14, borderTop: '1px dashed var(--border)', paddingTop: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                <span style={{ fontSize: 10.5, color: 'var(--fg-subtle)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                  {t('eoLookbackTitle', { s: poStatusLabel(view, t) })}
                </span>
                <button type="button" className="ph-btn ghost" style={{ marginLeft: 'auto', marginBlock: -7, height: 44, padding: '0 10px', flex: '0 0 auto' }} onClick={() => setView(null)}>
                  {t('eoBackToCurrent', { s: poStatusLabel(effectiveStatus, t) })}
                </button>
              </div>
              {(() => {
                const facts = lookbackFacts(viewStageId, events.events);
                if (!events.loaded) return null;
                if (facts.length === 0) return <div style={{ fontSize: 12.5, color: 'var(--fg-subtle)' }}>{t('eoLookbackNone')}</div>;
                return (
                  <div style={{ display: 'grid', gap: 4, fontSize: 13 }}>
                    {facts.map((f, i) => {
                      switch (f.kind) {
                        case 'submitted':
                          return <div key={i}><b>{t('eoLookbackSubmitted', { who: f.who ?? t('eoSomeone'), when: fmtDate(f.when, locale) })}</b> <span style={{ color: 'var(--fg-subtle)' }}>· {t('subUnitsCost', { n: f.qty, cost: fmtUSD(f.totalCost, locale) })}</span></div>;
                        case 'handoffPickup':
                          return <div key={i}>{t('acHandoffPickup')} <span style={{ color: 'var(--fg-subtle)' }}>· {f.byName ?? '—'}</span></div>;
                        case 'handoffLabel':
                          return <div key={i}>{t('acHandoffLabel')} <span className="mono" style={{ color: 'var(--fg-subtle)' }}>· {[f.carrier, f.trackingNumber].filter(Boolean).join(' ')}</span></div>;
                        case 'advanced':
                          return <div key={i}>{t('eoLookbackAdvanced', { who: f.who ?? t('eoSomeone'), when: fmtDate(f.when, locale), to: poStageName(f.to, t) })}</div>;
                        case 'doneNote':
                          return <div key={i} style={{ whiteSpace: 'pre-wrap' }}>{f.note}</div>;
                        case 'doneFile':
                          return <div key={i}><Icon name="paperclip" size={11} /> {f.filename}</div>;
                      }
                    })}
                  </div>
                );
              })()}
              {viewStageId === 'in_transit' && pkg && <div style={{ marginTop: 10 }}><PackageJourney pkg={pkg} /></div>}
            </div>
          )}

          {view === null && effectiveStatus === 'In Transit' && (
            <div style={{ marginTop: 14, borderTop: '1px dashed var(--border)', paddingTop: 10 }}>
              {order.handoffMethod === 'pickup' ? (
                <div style={{ fontSize: 13 }}>
                  <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>{t('hoPickup')}</div>
                  {t('poCollectedBy', { name: order.handoffBy?.name ?? '—' })}
                  <div style={{ fontSize: 12, color: 'var(--fg-subtle)', marginTop: 2 }}>{t('eoPickupNoCarrier', { wh: order.warehouse?.short ?? '' })}</div>
                </div>
              ) : pkg ? (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                    <span style={{ fontSize: 10.5, color: 'var(--fg-subtle)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>{t('orderShipment')}</span>
                    <button
                      type="button"
                      className="ph-btn ghost"
                      style={{ marginLeft: 'auto', marginBlock: -7, height: 44, padding: '0 10px', flex: '0 0 auto' }}
                      onClick={() => void refreshPkg()}
                      disabled={refreshState === 'busy'}
                    >
                      <Icon name="refresh" size={12} /> {refreshState === 'busy' ? t('poPkgRefreshing') : t('poPkgRefresh')}
                    </button>
                  </div>
                  <PackageJourney pkg={pkg} />
                  {typeof refreshState === 'object' && (
                    <div style={{ fontSize: 12, color: 'var(--warn-strong)', marginTop: 6 }} role="status">{refreshState.error}</div>
                  )}
                </>
              ) : (
                <div style={{ fontSize: 12.5, color: 'var(--fg-subtle)' }}>{t('eoNoDeliveryRecorded')}</div>
              )}
            </div>
          )}

          {view === null && order.manager && (
            <div style={{ marginTop: 14, borderTop: '1px dashed var(--border)', paddingTop: 10, fontSize: 13, display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <span style={{ fontSize: 10.5, color: 'var(--fg-subtle)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>{t('poManager')}</span>
              <span>{order.manager.name}</span>
            </div>
          )}

          {view === null && readiness.length > 0 && (
            <div style={{ marginTop: 14, borderTop: '1px dashed var(--border)', paddingTop: 10 }}>
              <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                {t('poReadyTitle')}
              </div>
              {readiness.map(r => (
                <button
                  key={r.key}
                  type="button"
                  className={'ph-check-row' + (r.met ? ' met' : '')}
                  onClick={() => r.target === 'products' ? navigate(poProductsPath(order.id))
                    : showFold(r.target)}
                >
                  <span className="ph-check-dot" aria-hidden>{r.met && <Icon name="check" size={10} stroke={3} />}</span>
                  <span>{r.label}</span>
                  <Icon name="chevronRight" size={13} className="arrow" />
                </button>
              ))}
            </div>
          )}
          {view === null && nextStatus && (
            <button
              className="ph-btn dark"
              style={{ width: '100%', marginTop: 14, height: 44 }}
              onClick={advance}
              disabled={!canAdvance}
            >
              <Icon name="flag" size={14} />
              {advanceLabel}
            </button>
          )}
          {!nextStatus && orderLocked && !isArchived && (
            <div style={{
              marginTop: 12, padding: '8px 12px', borderRadius: 10,
              background: 'var(--bg-soft)', color: 'var(--fg-subtle)',
              fontSize: 12, display: 'flex', alignItems: 'center', gap: 8,
              border: '1px solid var(--border)',
            }}>
              <Icon name="lock" size={12} />
              {effectiveStatus === 'Ready to Pay' ? t('lifecycleReadyToPayNote') : t('lifecycleDoneNote')}
            </div>
          )}
          {!nextStatus && !orderLocked && isPurchaser && effectiveStatus === 'Reviewing' && (
            <div style={{
              marginTop: 12, padding: '8px 12px', borderRadius: 10,
              background: 'var(--bg-soft)', color: 'var(--fg-subtle)',
              fontSize: 12, display: 'flex', alignItems: 'center', gap: 8,
              border: '1px solid var(--border)',
            }}>
              <Icon name="eye" size={12} /> {t('lifecycleManagerLock')}
            </div>
          )}
          {doneMeta && (doneMeta.note || doneMeta.attachments.length > 0) && (
            <div style={{
              marginTop: 12, padding: '10px 12px', borderRadius: 10,
              background: 'var(--bg-soft)', border: '1px solid var(--border)',
              display: 'grid', gap: 8,
            }}>
              <div style={{
                fontSize: 11, fontWeight: 600, color: 'var(--fg-subtle)',
                textTransform: 'uppercase', letterSpacing: '0.06em',
                display: 'flex', alignItems: 'center', gap: 6,
              }}>
                <Icon name="paperclip" size={11} /> {t('poDoneEvidenceTitle')}
              </div>
              {doneMeta.note && (
                <div style={{ fontSize: 12.5, whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>
                  {doneMeta.note}
                </div>
              )}
              {doneMeta.attachments.map(a => (
                <AttachmentChip
                  key={a.id}
                  a={a}
                  // Done evidence stays editable after the transition — the
                  // dialog only opens on the way into Done. Manager-only,
                  // mirroring the backend canWriteMeta gate.
                  onRemove={!isPurchaser ? () => removeDoneAtt(a.id) : undefined}
                />
              ))}
            </div>
          )}
        </div>

        {/* The lines live on their own screen: an 18-line PO is longer than a
            phone, and the order's stage, cost and fields were being scrolled
            past to reach them. The row states what that screen holds. */}
        <button
          className="ph-row"
          onClick={() => navigate(poProductsPath(order.id))}
          style={{ width: '100%', marginTop: 12, fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer' }}
        >
          <div className="ph-inv-thumb" style={{ width: 34, height: 34 }}>
            <Icon name="box" size={15} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 500 }}>
              {t('products')} <span className="mono" style={{ color: 'var(--fg-subtle)' }}>· {order.lines.length}</span>
            </div>
            <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 2 }}>
              {order.lines.length === 0
                ? t('poProductsRowEmpty')
                : <>{totals.qty} {totals.qty === 1 ? t('unit') : t('units2')} · {fmtUSD(cost.goods, locale)}{unpricedCount > 0 && <span style={{ color: 'var(--warn)' }}> · {t('grpUnpriced', { n: unpricedCount })}</span>}</>}
            </div>
          </div>
          <Icon name="chevronRight" size={15} className="arrow" />
        </button>

        {/* The money comes right after the products row it is computed from;
            the order's warehouse and payment type were answered once and are
            rarely revisited, so they follow. */}
        <div className="ph-card" style={{ marginTop: 12, padding: '12px 14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              {t('costBreakdown')}
            </div>
            <div style={{ fontSize: 11, color: 'var(--fg-subtle)', fontVariantNumeric: 'tabular-nums' }}>
              {totals.qty} {totals.qty === 1 ? t('unit') : t('units2')} · {productTotal} {productTotal === 1 ? t('item') : t('items')}
            </div>
          </div>

          {/* Goods, then fees, then the total they add up to — the same stack
              the desktop edit page shows, so the number is never a surprise.
              The commission rate and the PayPal id live in their folds. */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, marginTop: 10 }}>
            <span style={{ color: 'var(--fg-subtle)' }}>{t('goodsTotal')}</span>
            <span className="mono">{fmtUSD(cost.goods, locale)}</span>
          </div>

          {canEditOrder ? (
            <div className="ph-field-row" style={{ gridTemplateColumns: '110px 1fr', marginTop: 8 }}>
              <div className="ph-field" style={{ marginTop: 0 }}>
                <label>{t('otherFees')}</label>
                <input
                  className="input mono"
                  type="number"
                  min={0}
                  step="0.01"
                  inputMode="decimal"
                  value={fees.amount}
                  placeholder="0.00"
                  onChange={e => setMeta({ fees: { ...fees, amount: e.target.value } })}
                />
              </div>
              <div className="ph-field" style={{ marginTop: 0 }}>
                <label>{t('otherFeesNote')}</label>
                <input
                  className="input"
                  maxLength={280}
                  value={fees.note}
                  placeholder={t('otherFeesPh')}
                  onChange={e => setMeta({ fees: { ...fees, note: e.target.value } })}
                />
              </div>
            </div>
          ) : cost.fees > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', fontSize: 12, marginTop: 6 }}>
              <span style={{ color: 'var(--fg-subtle)', minWidth: 0, paddingRight: 10 }}>
                {t('otherFees')}
                {order.otherFeesNote && (
                  <span style={{ display: 'block', fontSize: 11, opacity: 0.8 }}>{order.otherFeesNote}</span>
                )}
              </span>
              <span className="mono">{fmtUSD(cost.fees, locale)}</span>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
            <span>{t('totalCost')}</span>
            <span className="mono" style={{ fontWeight: 600 }}>
              {fmtUSD(cost.total, locale)}
            </span>
          </div>
          {goodsNegotiated && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 11.5, marginTop: 4, color: 'var(--accent-strong)' }}>
              <span>{t('poNegotiatedLot')}</span>
              {showFinalSell && (
                <button
                  type="button"
                  className="btn sm ghost"
                  style={{ padding: '0 8px', minHeight: 44, marginBlock: -10, fontSize: 11.5 }}
                  disabled={followingLines}
                  onClick={() => { void followLines(); }}
                >
                  {t('poFollowLineTotal')}
                </button>
              )}
            </div>
          )}

          {/* The two profits, managers only. Unrealized is the list column's
              figure — margin on priced lines less the fee; Realized is what
              the units earned on completed sell orders, net of the commission
              paid, and only speaks for the units that sold. */}
          {showFinalSell && (() => {
            const unrealized = totals.margin - (order.otherFees ?? 0);
            const rz = order.realized ?? null;
            const fill = rz && rz.boughtQty > 0 ? Math.min(100, (rz.soldQty / rz.boughtQty) * 100) : 0;
            return (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, marginTop: 8, paddingTop: 8, borderTop: '1px dashed var(--border)' }}>
                  <span style={{ color: 'var(--fg-subtle)' }}>{t('unrealizedProfit')}</span>
                  <span className="mono" style={{ fontWeight: 600, color: `var(--${profitTone(unrealized)})` }}>
                    {fmtUSD(unrealized, locale)}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, marginTop: 6 }}>
                  <span style={{ color: 'var(--fg-subtle)' }}>{t('realizedProfit')}</span>
                  {rz ? (
                    <span className="mono" style={{ fontWeight: 600, color: `var(--${profitTone(rz.profit)})` }}>
                      {fmtUSD(rz.profit, locale)}
                    </span>
                  ) : (
                    <span style={{ color: 'var(--fg-subtle)' }}>{t('nothingSoldYet')}</span>
                  )}
                </div>
                {rz && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 6, fontSize: 11, color: 'var(--fg-subtle)' }}>
                    <span aria-hidden="true" style={{ flex: 1, height: 2, background: 'var(--border)', position: 'relative' }}>
                      <span style={{ position: 'absolute', inset: 0, width: `${fill}%`, background: 'var(--pos)' }} />
                    </span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{t('soldOfUnits', { n: rz.soldQty, of: rz.boughtQty })}</span>
                  </div>
                )}
                {order.sellOrders?.length ? (
                  <div style={{ marginTop: 6, fontSize: 11, color: 'var(--fg-subtle)' }}>
                    {t('eoSoldOn')}{' '}
                    <span className="mono">
                      {order.sellOrders.map(so => `${so.id} · ${so.customer} ×${so.qty}`).join(', ')}
                    </span>
                  </div>
                ) : null}
              </>
            );
          })()}
        </div>

        <div className="ph-section-h">
          <span>{t('orderDetails')}</span>
          <span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}>
            {canEditOrder ? t('phDetailsEditable') : t('phDetailsClosed')}
          </span>
        </div>

        {/* The desktop's tabs, as folds: same five, same order, same names,
            so the two shells never disagree about where a fact lives. */}
        <PhFold
          id="delivery"
          title={t('eoTabDelivery')}
          summary={<span className={needs('delivery') ? 'miss' : ''}>{deliverySummary}</span>}
          open={openFold === 'delivery'}
          onToggle={() => toggleFold('delivery')}
          mark={markFor('delivery', warehouseDirty || facts)}
        >
          <div className="ph-fold-ro">
            <div className="ph-field">
              <label htmlFor="ph-source">{t('hoSource')}</label>
              <select
                id="ph-source"
                className="select"
                value={source ?? ''}
                onChange={e => setMeta({ source: (e.target.value || null) as PackageSource | null })}
                disabled={!canEditOrder}
              >
                <option value="">{t('hoSourcePick')}</option>
                {PACKAGE_SOURCES.map(o => <option key={o} value={o}>{t(packageSourceLabelKey(o))}</option>)}
              </select>
            </div>
            <div className="ph-field">
              <label htmlFor="ph-warehouse">{t('warehouse')}</label>
              <select
                id="ph-warehouse"
                className="select"
                value={warehouseId}
                onChange={e => setMeta({ warehouseId: e.target.value })}
                disabled={!canEditOrder}
              >
                {/* An unset warehouse must not borrow the first option's name. */}
                {(warehouses.length === 0 || !warehouseId) && (
                  <option value={warehouseId}>{order.warehouse?.name ?? order.warehouse?.short ?? '—'}</option>
                )}
                {warehouses.map(w => (
                  <option key={w.id} value={w.id}>{w.short} — {w.region}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="ph-field">
            <label>{t('poDeliveryHow')}</label>
            <div className="seg ho-seg" role="radiogroup" aria-label={t('poDeliveryHow')}>
              {(['label', 'pickup'] as const).map(d => (
                <button
                  key={d}
                  type="button"
                  role="radio"
                  aria-checked={delivery === d}
                  className={delivery === d ? 'active' : ''}
                  onClick={() => canEditOrder && setMeta({ delivery: d })}
                  disabled={!canEditOrder}
                >
                  {t(d === 'pickup' ? 'hoPickup' : 'hoLabel')}
                </button>
              ))}
            </div>
          </div>
          {delivery === 'pickup' && (
            <div className="ph-field">
              <label htmlFor="ph-by">{t('hoPickedBy')}</label>
              <select
                id="ph-by"
                className="select"
                value={byUserId}
                onChange={e => setMeta({ byUserId: e.target.value })}
                disabled={!canEditOrder}
              >
                <option value="">{t('poCollectorPick')}</option>
                {memberNames.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </div>
          )}
          {delivery === 'label' && (
            <>
              <div className="ph-field">
                <label htmlFor="ph-tracking">{t('shipAddTrackingLabel')}</label>
                <input
                  id="ph-tracking"
                  className="input mono"
                  value={meta.tracking.raw}
                  onChange={e => setMeta({ tracking: { raw: e.target.value, pick: null } })}
                  placeholder={t('shipAddTrackingPh')}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={!canEditOrder}
                />
              </div>
              <div className="ho-carriers" role="radiogroup" aria-label={t('shipAddCarrierTitle')}>
                {CARRIERS.map(c => {
                  const lit = tracking.detected.includes(c);
                  const selected = tracking.carrier === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={'ho-carrier' + (lit ? ' lit' : '') + (selected ? ' selected' : '')}
                      data-carrier={c}
                      onClick={() => canEditOrder && setMeta({ tracking: { ...meta.tracking, pick: c } })}
                      disabled={!canEditOrder}
                    >
                      <span className="ho-carrier-name">{c}</span>
                      <span className="ho-carrier-fmt mono">{t(FMT_HINT_KEY[c])}</span>
                      {selected && <Icon name="check" size={13} />}
                    </button>
                  );
                })}
              </div>
              <div className="ship-add-hint" aria-live="polite">{tracking.hintKey ? t(tracking.hintKey) : ' '}</div>
            </>
          )}
          <div style={{ fontSize: 11.5, color: 'var(--fg-subtle)', lineHeight: 1.45 }}>
            {canEditOrder ? t('eoDeliveryEditableUntil') : t('eoDeliveryFrozen')}
          </div>
        </PhFold>

        <PhFold
          id="payment"
          title={t('eoTabPayment')}
          summary={<span className={needs('payment') ? 'miss' : ''}>{paymentSummary}</span>}
          open={openFold === 'payment'}
          onToggle={() => toggleFold('payment')}
          mark={markFor('payment', paymentDirty || methodDirty || payerDirty || paypalDirty)}
          bodyClassName="ph-pay"
        >
          <PaymentFields
            paidBy={payment} paidByUserId={paidByUserId} payers={payers}
            onPaidBy={(v, userId) => canEditOrder && setMeta({ payment: v, paidByUserId: v === 'self' ? userId : null })}
            method={paymentMethod}
            txnId={paypalTxnId} onTxnId={v => canEditOrder && setMeta({ paypalTxnId: v })}
            txnRequired={order.txnRequired === true}
            disabled={!canEditOrder}
            payerLocked={order.payerLocked === true}
            proof={proof}
            canEditProof={canAnnotate}
            idPrefix="ph"
            defaultPayerId={user?.id ?? null}
            sources={showAccounting ? {
              // Payments, the Business Account's ledger, is desktop-only. A PO
              // saved as Business-paid still shows its RMB book, read-only,
              // so the entries voided by the move stay reachable.
              business: order.payment === 'company'
                ? <PhAccountingSection orderId={order.id} kind="purchase" version={acctVersion} onRecord={setAcctPreset} />
                : null,
              // The book refuses a PO saved as Business-paid: save the switch first.
              rmb: order.payment === 'company'
                ? <div className="acct-hint">{t('paySaveFirstRmb')}</div>
                : <PhAccountingSection key={order.paidBy?.id ?? ''} orderId={order.id} kind="purchase" version={acctVersion} onRecord={setAcctPreset} />,
            } : undefined}
          />
        </PhFold>

        <PhFold
          id="commission"
          title={t('eoTabCommission')}
          summary={commissionSummary}
          open={openFold === 'commission'}
          onToggle={() => toggleFold('commission')}
          mark={markFor('commission', commission)}
        >
          <PhCommissionFields
            ownerId={ownerId} onOwner={pickOwner}
            ownerOptions={ownerOptions}
            commissionPct={commissionPct} onCommissionPct={v => setMeta({ commissionPct: v })}
            editable={canEditCommission}
            math={commissionMath}
            locale={locale}
            note={isPurchaser ? t('phCommissionByManager') : canEditOrder ? t('phCommissionEditableUntil') : t('phCommissionFixed')}
          />
          {/* The payment itself, under the maths. Its own .ph-pay wrapper:
              the phone rules for the labels hang off that class, and the fold
              body is shared with the fields above. */}
          <div className="ph-pay">
            <CommissionPaymentFields orderId={order.id} paidBy={commissionPaidBy} shots={commissionShots} editable={!isPurchaser}
              payments={commissionPayments} onLinked={() => { setAcctVersion(v => v + 1); setActivityRefreshKey(k => k + 1); void askDoneAfterCommission(); }}
              rmbFlow={showAccounting && (
                <PhAccountingSection orderId={order.id} kind="commission" version={acctVersion} onRecord={setAcctPreset} recordLabel="cpCreateRmb" recordHint="cpRmbCreateHint" />
              )} />
          </div>
        </PhFold>

        <PhFold
          id="notes"
          title={t('eoTabNotes')}
          summary={notesSummary}
          open={openFold === 'notes'}
          onToggle={() => toggleFold('notes')}
          mark={markFor('notes', notesDirty)}
        >
          <div className="ph-field">
            <label htmlFor="ph-notes">{t('orderNotes')}</label>
            <textarea
              id="ph-notes"
              className="input"
              value={notes}
              onChange={e => setMeta({ notes: e.target.value })}
              placeholder={t('orderNotesPh')}
              rows={3}
              disabled={!canAnnotate}
              style={{ width: '100%', resize: 'vertical', minHeight: 70, fontFamily: 'inherit', fontSize: 13, lineHeight: 1.45, padding: '10px 12px' }}
            />
          </div>
          {(submissionAtts.length > 0 || canAnnotate) && (
            <div className="ph-field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Icon name="paperclip" size={12} /> {t('poSubmissionEvidenceTitle')}
              </label>
              <div style={{ display: 'grid', gap: 8 }}>
                {submissionAtts.map(a => (
                  <AttachmentChip
                    key={a.id}
                    a={a}
                    onRemove={canAnnotate ? () => void removeSubmissionAtt(a) : undefined}
                  />
                ))}
                {canAnnotate && (
                  <AttachmentDropzone
                    boxHint={t('poSubmitAttachHint')}
                    uploading={proof.chatUploading}
                    onFiles={files => void addSubmissionFiles(files)}
                  />
                )}
              </div>
            </div>
          )}
        </PhFold>

        {can('actions.view') && (
          <PhFold
            id="actions"
            title={t('eoTabActions')}
            summary=""
            open={openFold === 'actions'}
            onToggle={() => toggleFold('actions')}
          >
            <PhActionsSection scope={{ po: order.id }} title={t('actPanelTitle')} />
          </PhFold>
        )}

        <PhFold
          id="activity"
          title={t('eoTabActivity')}
          summary={events.loaded ? t('phEventsN', { n: events.events.length }) : ''}
          open={openFold === 'activity'}
          onToggle={() => toggleFold('activity')}
        >
          <div style={{ margin: '-12px -14px -14px' }}>
            <OrderActivityLog bare events={events} />
          </div>
        </PhFold>

      </div>
      <div className="ph-action-bar">
        <div className="ph-action-row">
          {/* The total belongs where the decision is made, not 2,000px up the
              scroll. It states the figure; it is never typed. */}
          <div style={{ flex: '0 0 auto', paddingRight: 4, minWidth: 0 }}>
            <div style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: 'var(--fg-subtle)' }}>
              {t('totalCost')}
            </div>
            <div className="mono" style={{ fontSize: 17, fontWeight: 700, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}>
              {fmtUSD(cost.total, locale)}
            </div>
          </div>
          {/* Download, archive and delete are rare and two of them are
              destructive, so they sit one tap away behind More instead of
              beside the thumb's next step. */}
          <button
            type="button"
            className="ph-icon-btn"
            onClick={() => setMoreOpen(true)}
            aria-label={t('phPoMore')}
            aria-haspopup="dialog"
            style={{ width: 50, height: 50, borderRadius: 14, border: '1px solid var(--border-strong)', color: 'var(--fg-muted)' }}
          >
            <Icon name="more" size={18} />
          </button>
          {dirty && canAnnotate ? (
            <button
              className="ph-btn dark"
              onClick={save}
              disabled={saving}
            >
              <Icon name="check" size={16} /> {saving ? '…' : t('save')}
            </button>
          ) : nextStatus ? (
            // The next stage, the same move as the button in the status card,
            // kept in reach once that card has scrolled away.
            <button className="ph-btn dark" onClick={advance} disabled={!canAdvance} style={{ minWidth: 0 }}>
              <Icon name="flag" size={14} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{advanceLabel}</span>
            </button>
          ) : <div style={{ flex: 1 }} />}
        </div>
      </div>
      {moreOpen && (
        <PhSheet onBackdrop={() => setMoreOpen(false)} aria-label={t('phPoMore')}>
          <div className="ph-more-list">
            <button
              type="button"
              className="ph-more-item"
              onClick={() => {
                setMoreOpen(false);
                api.download(`/api/orders/${order.id}/spreadsheet`, `${order.id}.xlsx`).catch(handleFetchError);
              }}
            >
              <Icon name="download" size={16} /> {t('downloadPoXlsx')}
            </button>
            {canArchive && (
              <button
                type="button"
                className="ph-more-item"
                disabled={archiving}
                onClick={async () => {
                  setMoreOpen(false);
                  if (!isArchived) { setShowArchive(true); return; }
                  setArchiving(true);
                  try {
                    await unarchiveOrder(order.id);
                    // Mobile stays on the page (desktop navigates away), so
                    // the banner and the restored lines have to be re-read.
                    await refetchOrder();
                    onSaved(t('orderRestoredToast'));
                  } catch (e) {
                    handleFetchError(e);
                  } finally {
                    setArchiving(false);
                  }
                }}
              >
                <Icon name={isArchived ? 'rotate' : 'box'} size={16} /> {isArchived ? t('unarchiveOrder') : t('archiveOrder')}
              </button>
            )}
            {canDelete && (
              <button
                type="button"
                className="ph-more-item danger"
                onClick={() => { setMoreOpen(false); setTypedId(''); setShowDelete(true); }}
              >
                <Icon name="trash" size={16} /> {t('deleteOrder')}
              </button>
            )}
            <button type="button" className="ph-more-item cancel" onClick={() => setMoreOpen(false)}>
              {t('cancel')}
            </button>
          </div>
        </PhSheet>
      )}
      </>
      )}

      {revertConfirm && (
        <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) revertConfirm(false); }}>
          <div className="modal-shell" style={{ maxWidth: 380, width: '92vw' }} onClick={e => e.stopPropagation()}>
            <div className="modal-head">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                <div style={{
                  width: 36, height: 36, borderRadius: 8,
                  background: 'var(--warn-soft, #fef3c7)', color: 'var(--warn-strong, #92400e)',
                  display: 'grid', placeItems: 'center', flexShrink: 0,
                }}>
                  <Icon name="rotate" size={18} />
                </div>
                <div>
                  <div className="modal-title">{t('revertWarnTitle')}</div>
                  <div className="modal-sub">{t('revertWarnBody')}</div>
                </div>
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => revertConfirm(false)}>{t('cancel')}</button>
              <button className="btn primary" onClick={() => revertConfirm(true)}>{t('revertWarnConfirm')}</button>
            </div>
          </div>
        </div>
      )}

      {pendingRevert.length > 0 && (
        <RevertNoticeDialog
          orderId={order.id}
          changes={pendingRevert}
          onAcknowledged={() => { setPendingRevert([]); setActivityRefreshKey(k => k + 1); }}
          onDismiss={() => setPendingRevert([])}
        />
      )}

      {removingLineId && (
        <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) setRemovingLineId(null); }}>
          <div className="modal-shell" style={{ maxWidth: 380, width: '92vw' }} onClick={e => e.stopPropagation()}>
            <div className="modal-head">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                <div style={{
                  width: 36, height: 36, borderRadius: 8,
                  background: 'var(--neg-soft)', color: 'var(--neg)',
                  display: 'grid', placeItems: 'center', flexShrink: 0,
                }}>
                  <Icon name="trash" size={18} />
                </div>
                <div>
                  <div className="modal-title">
                    {t('removeLineTitle', {
                      name: itemLabel(order.lines.find(l => l.id === removingLineId)!) || '—',
                    })}
                  </div>
                  <div className="modal-sub">{t('removeLineSub')}</div>
                </div>
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setRemovingLineId(null)}>{t('cancel')}</button>
              <button
                className="btn"
                style={{ background: 'var(--neg)', color: 'white', borderColor: 'var(--neg)' }}
                onClick={() => removeLine(removingLineId)}
              >
                {t('delete')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDelete && (
        <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !deleting) setShowDelete(false); }}>
          <div className="modal-shell" style={{ maxWidth: 380, width: '92vw' }} onClick={e => e.stopPropagation()}>
            <div className="modal-head">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                <div style={{
                  width: 36, height: 36, borderRadius: 8,
                  background: 'var(--neg-soft)', color: 'var(--neg)',
                  display: 'grid', placeItems: 'center', flexShrink: 0,
                }}>
                  <Icon name="trash" size={18} />
                </div>
                <div>
                  <div className="modal-title">{t('deleteOrderTitle', { id: order.id })}</div>
                  <div className="modal-sub">{t('deleteOrderSub')}</div>
                </div>
              </div>
            </div>
            <div className="modal-body">
              <div className="field">
                <label className="label">
                  {t('deleteOrderTypeConfirm', { id: order.id })}
                </label>
                <input
                  className="input mono"
                  value={typedId}
                  onChange={e => setTypedId(e.target.value)}
                  placeholder={order.id}
                  autoFocus
                  disabled={deleting}
                />
              </div>
            </div>
            <div className="modal-foot">
              <button
                className="btn"
                onClick={() => setShowDelete(false)}
                disabled={deleting}
              >
                {t('cancel')}
              </button>
              <button
                className="btn"
                style={{
                  background: 'var(--neg)', color: 'white', borderColor: 'var(--neg)',
                  opacity: deleting || typedId !== order.id ? 0.5 : 1,
                }}
                disabled={deleting || typedId !== order.id}
                onClick={async () => {
                  setDeleting(true);
                  try {
                    await deleteOrder(order.id);
                    onDeleted();
                  } catch (e) {
                    handleFetchError(e);
                    setDeleting(false);
                  }
                }}
              >
                {deleting ? t('deleting') : t('deleteOrderConfirmCta')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showArchive && (
        <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !archiving) { setShowArchive(false); setArchiveConflict(null); } }}>
          <div className="modal-shell" style={{ maxWidth: archiveConflict ? 440 : 380, width: '92vw' }} onClick={e => e.stopPropagation()}>
            <div className="modal-head">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                <div style={{
                  width: 36, height: 36, borderRadius: 8,
                  background: 'oklch(0.96 0.04 295)', color: 'oklch(0.45 0.16 295)',
                  display: 'grid', placeItems: 'center', flexShrink: 0,
                }}>
                  <Icon name="box" size={18} />
                </div>
                <div>
                  <div className="modal-title">
                    {archiveConflict ? t('archiveConflictTitle') : t('archivePromptTitle', { id: order.id })}
                  </div>
                  <div className="modal-sub">
                    {archiveConflict ? t('archiveConflictIntro', { id: order.id }) : t('archivePromptSub')}
                  </div>
                </div>
              </div>
            </div>
            {archiveConflict && (
                <div className="modal-body" style={{ paddingTop: 0 }}>
                  <ArchiveConflictList conflict={archiveConflict} />
                </div>
            )}
            <div className="modal-foot">
              <button
                className="btn"
                onClick={() => { setShowArchive(false); setArchiveConflict(null); }}
                disabled={archiving}
              >
                {t('cancel')}
              </button>
              <button
                className={archiveConflict ? 'btn' : 'btn accent'}
                style={archiveConflict ? { color: 'var(--neg)', borderColor: 'var(--neg)' } : undefined}
                disabled={archiving}
                onClick={async () => {
                  setArchiving(true);
                  try {
                    await archiveOrder(order.id, { removeFromSellOrders: !!archiveConflict });
                    await refetchOrder();
                    setShowArchive(false);
                    setArchiveConflict(null);
                    setArchiving(false);
                    onSaved(t('orderArchivedToast'));
                  } catch (e) {
                    const conflict = readArchiveConflict(e);
                    setArchiving(false);
                    if (conflict) { setArchiveConflict(conflict); return; }
                    handleFetchError(e);
                    setShowArchive(false);
                    setArchiveConflict(null);
                  }
                }}
              >
                {archiving ? '…' : archiveConflict ? t('archiveConflictConfirm') : t('archive')}
              </button>
            </div>
          </div>
        </div>
      )}

      {lightboxUrl && (
        <ImageLightbox url={lightboxUrl} alt={t('aiPhotoLabel')} onClose={() => setLightboxUrl(null)} />
      )}

      {handoffOpen && user && (
        <PhHandoffSheet
          init={{
            order,
            lines: { count: order.lines.length, units: totals.qty, goods: cost.goods, zeroCost: zeroCostLines(order.lines).length },
            zeroCostConfirmed,
            warehouseId: warehouseId || (order.warehouse?.id ?? ''),
            payment,
            paidByUserId,
            paymentMethod,
            paypalTxnId,
            proof,
            currentUser: { id: user.id, name: user.name },
          }}
          onClose={() => setHandoffOpen(false)}
          onDone={async () => {
            setHandoffOpen(false);
            await refetchOrder();
            setActivityRefreshKey(k => k + 1);
          }}
        />
      )}
      {uncountedAsk && boxProgress && (
        <UncountedApproveDialog
          checked={boxProgress.checked}
          total={boxProgress.total}
          onCancel={() => { setUncountedAsk(false); setTakeoverAnswer(null); }}
          onConfirm={() => { setUncountedAsk(false); setCommissionOpen(true); }}
        />
      )}
      {commissionOpen && (
        <PhCommissionSheet
          boxCheck={boxProgress}
          ownerId={ownerId} onOwner={pickOwner}
          ownerOptions={ownerOptions}
          commissionPct={commissionPct} onCommissionPct={v => setMeta({ commissionPct: v })}
          editable
          math={commissionMath}
          locale={locale}
          deliverySummary={deliverySummary}
          paymentSummary={paymentSummary}
          busy={advancing}
          onClose={() => { setCommissionOpen(false); setTakeoverAnswer(null); }}
          onConfirm={() => void confirmCommission()}
        />
      )}
      {doneDialogOpen && (
        <StatusChangeDialog
          orderId={order.id}
          to="Done"
          currentStatus={effectiveStatus}
          initialNote={doneMeta?.note ?? ''}
          initialAttachments={doneMeta?.attachments ?? []}
          attachments={commissionShots}
          apiBase="/api/orders"
          variant="purchase"
          notice={<CommissionUnpaidNotice hidden={commissionPayments.hidden} />}
          // The note live-saves inside the dialog, so a cancel still needs a
          // refetch for the read-only block to reflect it.
          onCancel={() => { setDoneDialogOpen(false); setTakeoverAnswer(null); refetchOrder(); }}
          onConfirm={async () => {
            setDoneDialogOpen(false);
            // Set whenever the dialog is open: it is only opened after the question.
            if (takeoverAnswer) await doAdvance(takeoverAnswer);
          }}
          onMutated={() => setActivityRefreshKey(k => k + 1)}
        />
      )}
      {acctPreset && (
        <PhAccountingSheet
          preset={acctPreset}
          onClose={() => setAcctPreset(null)}
          onSaved={r => {
            const commissionCreated = r.kind === 'commission' && r.direction === 'out' && r.created;
            setAcctPreset(null);
            setAcctVersion(v => v + 1);
            onSaved(t('acctRecordedToast', { id: r.id }));
            if (r.kind === 'commission') commissionPayments.reload();
            // A commission entry names its manager as the payer when nobody was on file.
            if (r.commissionPaidBy !== undefined) {
              commissionPaidBy.sync(r.commissionPaidBy);
              setActivityRefreshKey(k => k + 1);
            }
            if (commissionCreated) void askDoneAfterCommission();
          }}
        />
      )}
      <CommissionPaidByConfirm paidBy={commissionPaidBy} />
      {doneAsk && (
        <CommissionDoneAsk
          orderId={order.id}
          onCancel={() => setDoneAsk(false)}
          onConfirm={() => { setDoneAsk(false); void advance(); }}
        />
      )}
      {takeover.dialog}
      {zeroCostAsk && (
        <ZeroCostConfirmDialog
          lines={zeroCostAsk}
          onCancel={() => setZeroCostAsk(null)}
          onConfirm={() => { setZeroCostAsk(null); setZeroCostConfirmed(true); setHandoffOpen(true); }}
        />
      )}
    </div>
  );
}
