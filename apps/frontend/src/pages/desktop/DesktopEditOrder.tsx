import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { LineHeldChips, lineHeldTitle } from '../../components/LineHeldChips';
import type { ReactNode } from 'react';
import { Icon, type IconName } from '../../components/Icon';
import { Modal } from '../../components/Modal';
import { useCan } from '../../lib/access';
import { useT } from '../../lib/i18n';
import { useAuth } from '../../lib/auth';
import { useEffectiveUser } from '../../lib/tweaks';
import { api, deleteOrder, archiveOrder, unarchiveOrder, followLineTotal, ApiError } from '../../lib/api';
import { readArchiveConflict, type ArchiveConflict } from '../../lib/archiveConflict';
import { checkProgress, readStageMoved, type ChecksResponse } from '../../lib/boxCheck';
import { costPayerLabel, poStageName } from '../../lib/orderPresentation';
import { costPayerDraft, payerAfterOwnerChange, payerChoices } from '../../lib/poFacets';
import { useMembers } from '../../lib/useManagers';
import { ArchiveConflictList } from '../../components/ArchiveConflictList';
import { SoldBadge } from '../../components/SoldBadge';
import { handleFetchError, showErrorDialog } from '../../lib/errorToast';
import { fmtUSD, fmtDateShort } from '../../lib/format';
import {
  ORDER_STATUSES, LIFECYCLE_STATUS, lifecycleOf, statusTone,
} from '../../lib/status';
import { poEffectiveCost, parseFeeInput, feeEq, rateEq, readStoredGoodsTotal } from '../../lib/poTotals';
import type { Category, Order, OrderLine, Warehouse } from '../../lib/types';
import { LineDrawer } from './submit/LineDrawer';
import {
  blankLine, brandConfirmPending, duplicatesByIndex, findDuplicatePartNumbers, focusLineQty,
  lineBlockerMessages, patchEditsLine, type DuplicatePartGroup, type Line,
} from './submit/line';
import { usePartQuestion } from '../../components/RamPartCheck';
import { settlePartQuestions } from '../../lib/ramPartQuestion';
import { editLineToPatch, orderLineToEditLine, type EditLine } from './submit/editLine';
import { DupPartDialog } from './submit/DupPartDialog';
import { ProductNo } from './submit/ProductNo';
import { lineRef, newOrdinals, productCount } from '../../lib/productNo';
import { AddLineMenu } from './submit/AddLineMenu';
import { OrderCategoryChips } from '../../components/OrderCategoryChips';
import {
  linePhotos, deleteLinePhoto, uploadedPhotoCount, useLinePhotoBuffer,
  type LinePhoto, type PendingPhoto,
} from '../../lib/linePhotos';
import { groupLines, shouldGroup, displayRows, catTone, pricedTotals, lineSpecLabel, lineIsNamed } from '../../lib/lineGroups';
import { CostTape } from '../../components/CostTape';
import { useMarketLookup } from '../../lib/useMarketLookup';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { confirmDiscard, useUnsavedGuard } from '../../lib/unsavedGuard';
import { derivePoPermissions, lineShippedOn } from '../../lib/poPermissions';
import { ImageLightbox } from '../../components/ImageLightbox';
import { cascadePatch, formatPaymentNo, serialIssue } from '@recycle-erp/shared';
import { lineRequirements, missingFieldNames, zeroCostLines } from '../../lib/lineRequirements';
import { SerialCheckDialog, type SerialLineIssue } from '../../components/SerialCheckDialog';
import { OrderActivityLog } from '../../components/OrderActivityLog';
import { RevertNoticeDialog } from '../../components/RevertNoticeDialog';
import { HandoffDialog } from '../../components/HandoffDialog';
import { ZeroCostConfirmDialog } from '../../components/ZeroCostConfirmDialog';
import { UncountedApproveDialog } from '../../components/UncountedApproveDialog';
import { CommissionUnpaidNotice } from '../../components/CommissionUnpaidNotice';
import { earningsSplit } from '../../lib/reviewPricing';
import { PaymentFields } from '../../components/PaymentFields';
import type { HandoffDelivery, HandoffMethod } from '../../lib/handoff';
import { usePaymentProof } from '../../lib/usePaymentProof';
import { readHashQuery, readPoLineQuery, replaceHashQuery } from '../../lib/route';
import { poReadiness, type ReadinessTab } from '../../lib/poReadiness';
import { useOrderEvents } from '../../lib/useOrderEvents';
import type { StageId } from '../../lib/orderLookback';
import { useTrackingInput } from '../../lib/useTrackingInput';
import { packageSourceLabelKey, type PackageSource } from '../../lib/packageSource';
import { refreshPackage } from '../../lib/packages';
import { OrderTabs, TAB_IDS, type TabId } from './order/OrderTabs';
import { DeliveryTab } from './order/DeliveryTab';
import { CommissionTab } from './order/CommissionTab';
import { StagePanel, type RefreshState } from './order/StagePanel';
import { StageLookback } from './order/StageLookback';
import { OrderFooter } from './order/OrderFooter';
import { PoPaymentsLedger } from './order/PoPaymentsLedger';
import { BankTxnLinkPicker } from '../../components/BankTxnLinkPicker';
import { hasLiveCostPayment, liveCostPayment, showCostPicker, type CostLinkState, type LedgerLink } from '../../lib/poPayments';
import { AccountingCard } from './accounting/AccountingCard';
import type { SavedEntry } from '../../lib/useAccountingEntryForm';
import { StatusChangeDialog, type StatusAttachment } from '../../components/StatusChangeDialog';
import { CommissionDoneAsk, CommissionPaidByConfirm, type CommissionShots } from '../../components/CommissionPaymentFields';
import { AttachmentChip } from '../../components/AttachmentChip';
import { AttachmentDropzone } from '../../components/AttachmentDropzone';
import { loadWarehouses } from '../../lib/warehouses';
import { useReviewModeEntry } from './ReviewModeEntry';
import { useManagerTakeover } from '../../components/ManagerTakeoverDialog';
import { PaymentMismatchBanner, usePaymentMismatchConfirm } from '../../components/PaymentMismatch';
import { paymentGap } from '../../lib/paymentGap';
import { useCommissionPayments } from '../../lib/useCommissionPayments';
import { useCommissionPaidBy } from '../../lib/useCommissionPaidBy';
import { ActionsPanel, useRecordActions } from './actions/ActionsPanel';

// The uppercase heading over each block of the action card.
const SectionHead = ({ icon, children }: { icon: IconName; children: ReactNode }) => (
  <div style={{
    display: 'flex', alignItems: 'center', gap: 8, width: '100%',
    fontSize: 11, fontWeight: 600, color: 'var(--fg-subtle)',
    textTransform: 'uppercase', letterSpacing: '0.06em',
    marginBottom: 10,
  }}>
    <Icon name={icon} size={12} /> {children}
  </div>
);

// The tab whose facts a stage is about. Draft keeps Delivery (its readiness
// rows already jump wherever they need to); Reviewing and Done suggest nothing.
const STAGE_TAB: Partial<Record<string, TabId>> = {
  'In Transit': 'delivery',
  'Ready to Pay': 'commission',
};

const REOPEN_TARGETS: Record<string, string[]> = {
  'Done': ['Reviewing', 'Ready to Pay'],
  'Ready to Pay': ['Reviewing', 'Done'],
};

// The payment-tab readiness keys that are proof rules, as opposed to facts.
const PROOF_KEYS = new Set(['poTxnRequired', 'hoNeedCashShot', 'hoNeedChatShot']);

type Props = {
  order: Order;
  onCancel: () => void;
  onSaved: (msg: string) => void;
  /** Re-reads the order and remounts the page on it — after a stage move,
   *  so the user lands on the new stage's panel instead of back on the list.
   *  Optional so an older shell that still navigates away keeps working. */
  onReload?: () => Promise<void>;
};

// Edit-order page lifted from design/dashboard.jsx#EditOrderPage. Table is
// read-only summary rows; clicking a row opens the right-side LineDrawer
// (same component the new-order flow uses), passed `editing={true}` so the
// drawer adds sell-price + revenue/profit/margin. Meta row + status stepper
// + Cancel/Save sit in a sticky bottom card.
//
// Purchasers stay in control through Draft and In Transit, then hand the
// order off to the manager at Reviewing (where pricing happens). Managers may
// move it through any stage and edit prices/qty. Once an order reaches "Done"
// the whole page becomes read-only.
export function DesktopEditOrder({ order, onCancel, onSaved, onReload }: Props) {
  const { t, lang, locale } = useT();
  const { user } = useAuth();
  const isPurchaser = user?.role !== 'manager';
  // The final-sell column follows the role-preview tweak (the API nulls the
  // figure under it); edit rights above stay on the real role.
  const isManager = useEffectiveUser()?.role === 'manager';
  // Edit rights, the same rule the phone uses (lib/poPermissions.ts). A
  // closed order keeps its stage moves for managers (canReopen); everything
  // else stays read-only until such a move lands, except what payment review
  // keeps (paymentReview): sell price, commission rate, note and files. The
  // sell price goes through the inventory line PATCH, which takes it on a
  // closed-book PO; PATCH /api/orders refuses every line field there.
  const {
    effectiveStatus, isArchived, orderLocked, canEditOrder: mayEditOrder, revertOnSave,
    isOwnerOrManager, canAnnotate, canReopen, paymentReview,
  } = derivePoPermissions({ isPurchaser, userId: user?.id, order });
  // A purchaser's edit to a PO under review pulls it back to Draft, so the
  // page opens it read-only and the edit is asked for, not stumbled into.
  const reviewHold = isPurchaser && effectiveStatus === 'Reviewing' && !isArchived;
  const [changeRequested, setChangeRequested] = useState(false);
  const viewOnlyReview = reviewHold && !changeRequested;
  const canEditOrder = mayEditOrder && !viewOnlyReview;
  const notesOpen = canAnnotate || paymentReview;
  const [status, setStatus] = useState(effectiveStatus);
  // The stage as last written. Normally the one the page opened with, but a
  // save that has to keep the user here (a photo upload that failed) has
  // already advanced the order — re-sending it would step it on again.
  const [savedStatus, setSavedStatus] = useState(effectiveStatus);
  const takeover = useManagerTakeover();
  const mismatch = usePaymentMismatchConfirm();
  // A move that finds the order elsewhere is another write path that learns
  // where it stands — see applyLifecycle.
  const { enter: enterReview, prompt: reviewPrompt } = useReviewModeEntry({
    onStale: (_id, lifecycle) => applyLifecycle(lifecycle),
  });
  const [warehouseId, setWarehouseId] = useState<string>(order.warehouse?.id ?? '');
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  // Submitting is the one stage move a purchaser makes. Everything after it is
  // the manager's — any manager, whichever warehouse the order is for — and a
  // purchaser edit moves the stage on its own, so past Draft the stepper
  // offers nothing to pick.
  //
  // Keyed off `savedStatus`, not the `order` prop: an edit that sent the order
  // back to Draft has already moved the stage, and the prop does not refetch
  // while this page is open. Reading the prop leaves the purchaser told to
  // "submit it again" with only the stage they just left on offer.
  const allowedStatuses: string[] = isPurchaser
    ? savedStatus === 'Draft' ? ['Draft', 'In Transit'] : [savedStatus]
    : [...ORDER_STATUSES];
  // Optional Done evidence (note + attachments). The dialog live-saves to the
  // backend; these mirror its latest confirmed state for the read-only block.
  const [doneDialogOpen, setDoneDialogOpen] = useState(false);
  const [doneAsk, setDoneAsk] = useState(false);
  // The Draft → In Transit hand-off: opened from the stepper, it saves its own
  // fields and advances in one call, so it wants a clean page underneath.
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [zeroCostAsk, setZeroCostAsk] = useState<ReadonlyArray<EditLine> | null>(null);
  const [uncountedAsk, setUncountedAsk] = useState<{ checked: number; total: number } | null>(null);
  const [zeroCostConfirmed, setZeroCostConfirmed] = useState(false);
  const [doneNote, setDoneNote] = useState(order.statusMeta?.['Done']?.note ?? '');
  const [doneAttachments, setDoneAttachments] = useState<StatusAttachment[]>(
    order.statusMeta?.['Done']?.attachments ?? [],
  );
  // Kept in the server's canon (uppercase, no spaces) so dirty-compare is
  // exact against what a save round-trips.
  const [paypalTxn, setPaypalTxn] = useState<string>(order.paypalTxnId ?? '');
  // The payment proof — chat (Submission), cash screenshot (Payment) and
  // commission screenshot (Commission) attachments plus the PayPal scan —
  // shared with the hand-off dialog.
  const proof = usePaymentProof({
    orderId: order.id,
    chatAtts: order.statusMeta?.['Submission']?.attachments ?? [],
    proofAtts: order.statusMeta?.['Payment']?.attachments ?? [],
    commissionAtts: order.statusMeta?.['Commission']?.attachments ?? [],
    setTxnId: setPaypalTxn,
  });
  const submissionAtts = proof.chatAtts;
  // The commission screenshot, as the Commission tab and the Done dialog both
  // see it: one store, so a file attached in either shows in the other. Not
  // in the page's draft — it writes through, the order being a closed book by
  // the time the commission is paid.
  const commissionShots: CommissionShots = {
    atts: proof.commissionAtts,
    uploading: proof.commissionUploading,
    // The server names the uploader when nobody is on file; anyone else on
    // file is offered to them through the confirm.
    add: files => void proof.addCommissionFiles(files).then((p) => {
      if (p !== undefined) commissionPaidBy.adopt(p);
      setActivityKey(k => k + 1);
    }),
    remove: att => void proof.removeCommissionAtt(att).then(() => setActivityKey(k => k + 1)),
  };

  // Done evidence stays editable after the transition — the dialog only opens
  // on the way into Done, so without this a wrong photo was stuck forever.
  // Manager-only, mirroring the backend canWriteMeta gate.
  const removeDoneAtt = async (att: StatusAttachment) => {
    try {
      await api.delete<{ ok: true }>(`/api/orders/${order.id}/status-meta/Done/attachments/${att.id}`);
      setDoneAttachments(prev => prev.filter(a => a.id !== att.id));
      setActivityKey(k => k + 1);
    } catch (e) {
      handleFetchError(e);
    }
  };
  const [activityKey, setActivityKey] = useState(0);
  const [costLedgerKey, setCostLedgerKey] = useState(0);
  // A PO's cost is one bank payment: once one is linked the picker steps
  // aside, and a second goes through the Payments page on purpose. Unknown
  // until the ledger answers, which hides the picker too.
  const [costLink, setCostLink] = useState<CostLinkState>(null);
  // A bank payment linked as the cost of a PO saved as self-paid, from
  // Payments: the RMB Flow side names it rather than drawing the bank ledger,
  // since one side shows one book.
  const [rmbBankLinked, setRmbBankLinked] = useState<number | null>(null);
  useEffect(() => {
    if (!isManager || order.payment !== 'self') { setRmbBankLinked(null); return; }
    let alive = true;
    api.get<{ payments: LedgerLink[] }>(`/api/bank-transactions/by-order/${encodeURIComponent(order.id)}`)
      .then(r => { if (alive) setRmbBankLinked(liveCostPayment(r.payments)?.paymentNo ?? null); })
      .catch(() => { /* the hint is a side note; the page works without it */ });
    return () => { alive = false; };
  }, [isManager, order.id, order.payment]);
  const costLinkKey = `${order.id}:${costLedgerKey}`;
  const [lines, setLines] = useState<EditLine[]>(() => order.lines.map(orderLineToEditLine));
  // Files picked for a line that has no DB id to hang them off yet — one added
  // in this session and not yet confirmed. Keyed by _cid, the only handle such
  // a line has, and flushed once the id lands.
  const photos = useLinePhotoBuffer((cid, saved) =>
    setLines(ls => ls.map(l =>
      (l._cid === cid ? { ...l, photos: [...(l.photos ?? []), ...saved] } : l))));

  // Upload what was buffered for a line, now that it has an id. Returns how
  // many are still queued because their upload failed: those keep their File
  // and their preview, since it is the only copy of that picture there is.
  const flushPendingPhotos = async (
    cid: string, lineId: string, items?: PendingPhoto[],
  ): Promise<number> => (await photos.flush(cid, order.id, lineId, items)).failed.length;

  // A line that came from the server has somewhere to put a photo right away;
  // one added in this session doesn't until Confirm line or Save gives it an id.
  const addLinePhotos = (idx: number, files: FileList | null) => {
    const l = lines[idx];
    if (!l) return;
    const added = photos.add(l._cid, uploadedPhotoCount(l.photos), files);
    if (!added.length || !l._id) return;
    void flushPendingPhotos(l._cid, l._id, added)
      .then(failed => { if (failed) showErrorDialog(t('linePhotoUploadFailed')); });
  };

  // Photos held against a line that already has somewhere to put them: an
  // upload that failed, nothing else. What the Retry action offers.
  const retryablePhotos = lines.reduce(
    (n, l) => n + (l._id ? photos.queuedFor(l._cid).length : 0), 0);

  // Set when a save wrote the order but left photos behind: the page has to
  // stay put, so it also owes the user the exit once they are uploaded.
  const [heldAfterSave, setHeldAfterSave] = useState(false);

  const retryQueuedPhotos = async () => {
    const flushed = await Promise.all(lines
      .filter(l => l._id && photos.queuedFor(l._cid).length)
      .map(l => flushPendingPhotos(l._cid, l._id!)));
    if (flushed.reduce((a, b) => a + b, 0) > 0) {
      showErrorDialog(t('linePhotoUploadFailed'));
      return;
    }
    if (heldAfterSave) onSaved(t('eoSavedToast', { id: order.id }));
  };

  const removeLinePhoto = async (idx: number, photo: LinePhoto) => {
    const l = lines[idx];
    if (!l?._id) return;
    try {
      await deleteLinePhoto(order.id, l._id, photo.id);
      setLines(ls => ls.map((x, j) =>
        (j === idx ? { ...x, photos: (x.photos ?? []).filter(p => p.id !== photo.id) } : x)));
    } catch { showErrorDialog(t('linePhotoDeleteFailed')); }
  };
  // Line ids that exist in the DB. Seeded from the server's set and grown by
  // the drawer's Confirm-line write-through — `order.lines` is a snapshot from
  // page load and never learns about those, so a line added+confirmed and then
  // removed would otherwise be missed by save()'s removeLineIds diff.
  const [persistedIds, setPersistedIds] = useState<string[]>(() => order.lines.map(l => l.id));
  const [notes, setNotes] = useState<string>(order.notes ?? '');
  const [payment, setPayment] = useState<'company' | 'self'>(order.payment);
  const [paidByUserId, setPaidByUserId] = useState<string | null>(order.paidBy?.id ?? null);
  const setPayer = (v: 'company' | 'self', userId: string | null) => {
    setPayment(v);
    setPaidByUserId(v === 'self' ? userId : null);
  };
  // Nothing picks a method any more: a company PO is PayPal (null reads as
  // PayPal), and cash is only ever a legacy PO's saved value.
  const paymentMethod: HandoffMethod | null = order.paymentMethod ?? null;
  // The hand-off's facts, now the Delivery tab's to edit: where the goods came
  // from, how they travel, who collected them, which box carries them. The
  // box is read from the order's newest package and kept locally so a Refresh
  // can replace it without a refetch.
  const [source, setSource] = useState<PackageSource | null>(order.source ?? null);
  const [delivery, setDelivery] = useState<HandoffDelivery | null>(order.handoffMethod ?? null);
  const [byUserId, setByUserId] = useState<string>(order.handoffBy?.id ?? '');
  const tracking = useTrackingInput(
    order.handoffMethod === 'label' ? order.package?.trackingNumber ?? '' : '',
    order.handoffMethod === 'label' ? order.package?.carrier ?? null : null,
  );
  const [pkg, setPkg] = useState(order.package ?? null);
  const [refreshState, setRefreshState] = useState<RefreshState>('idle');
  const refreshPkg = async () => {
    if (!pkg) return;
    setRefreshState('busy');
    try {
      const r = await refreshPackage(pkg.id);
      setPkg({ ...pkg, ...r.package, trackingStatus: r.package.trackingStatus ?? pkg.trackingStatus });
      setRefreshState('idle');
    } catch (e) {
      // 501 is "tracking is not switched on" and reaches the page verbatim;
      // anything else is the provider's or the network's fault, said briefly.
      setRefreshState({ error: e instanceof ApiError && e.status === 501 ? e.message : t('poPkgRefreshFailed') });
    }
  };
  // Every role may pick a collector or a payer from the names list.
  const memberNames = useMembers();
  // Which stage the status section is showing. Null follows the order; a
  // reached step sets it to look back at what that stage recorded. Any
  // stage change snaps it back — a move is the news.
  const [view, setView] = useState<string | null>(null);
  // The open tab, kept in the route's query so a readiness row, a reload and
  // a copied link all land on the same section. A copied link wins; otherwise
  // the stage suggests the tab its facts live under — the box while In
  // Transit, the commission once it is owed — and the user may pick another.
  const hasActions = useCan()('actions.view');
  const tabs = hasActions ? TAB_IDS : TAB_IDS.filter(id => id !== 'actions');
  const [pickedTab, setTabState] = useState<TabId>(() => {
    const q = readHashQuery().get('tab');
    return tabs.includes(q as TabId)
      ? (q as TabId) : STAGE_TAB[status] ?? 'delivery';
  });
  const tab = tabs.includes(pickedTab) ? pickedTab : 'delivery';
  const setTab = (next: TabId) => {
    setTabState(next);
    const q = readHashQuery();
    if (next === 'delivery') q.delete('tab'); else q.set('tab', next);
    replaceHashQuery(q);
  };
  const events = useOrderEvents(order.id, activityKey);
  // The Actions cards about this PO: their own tab, and the count on it.
  const recActions = useRecordActions('po', order.id, { label: order.id });
  // A stage change that lands snaps the look-back shut and re-suggests the
  // tab — keyed off the written stage, so a move that is taken back leaves the
  // tab where the user had it. Judged against the stage the page last saw,
  // not "first run": the deep link above has had its say, and React's dev
  // double-mount must not read as a change.
  const seenStatus = useRef(savedStatus);
  useEffect(() => {
    setView(null);
    if (seenStatus.current === savedStatus) return;
    seenStatus.current = savedStatus;
    const suggested = STAGE_TAB[savedStatus];
    if (suggested) setTab(suggested);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedStatus]);
  // Default to 0% when no rate has been set on the order yet, so the field
  // and the side commission summary show a concrete value out of the gate
  // instead of a blank input. Saving 0 against a still-null DB rate is
  // suppressed below by treating null and 0 as equivalent.
  const [commissionPct, setCommissionPct] = useState<string>(
    order.commissionRate != null ? String(+(order.commissionRate * 100).toFixed(2)) : '0');
  // Fees are charged on top of the goods total, so they get their own input
  // rather than being folded into the override. '' renders as no fee.
  const [otherFeesInput, setOtherFeesInput] = useState<string>(
    order.otherFees > 0 ? order.otherFees.toFixed(2) : '',
  );
  const [otherFeesNote, setOtherFeesNote] = useState<string>(order.otherFeesNote ?? '');
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [typedId, setTypedId] = useState('');
  const [deleting, setDeleting] = useState(false);
  // A reverted order is a Draft again, but it is not a fresh one: once it has
  // been submitted the record stays, and archive is the way to hide it.
  const canDelete = canEditOrder && effectiveStatus === 'Draft' && !order.everSubmitted;

  // Archive: owner-or-manager, any non-Draft stage. Either flips to the other.
  // (Draft uses Delete instead; the backend enforces the same split.)
  // Mirrors the backend: a reverted order is a Draft that HAS been submitted,
  // and Delete refuses exactly those — so Archive has to take it, or the order
  // offers neither. Unarchiving is always available once archived.
  const canArchive = isOwnerOrManager
    && (!!order.archivedAt || effectiveStatus !== 'Draft' || !!order.everSubmitted);
  const [showArchive, setShowArchive] = useState(false);
  const [archiving, setArchiving] = useState(false);
  // The archive endpoint's answer when stock sits on open sell orders: the
  // modal turns into that question until the user confirms or cancels.
  const [archiveConflict, setArchiveConflict] = useState<ArchiveConflict | null>(null);
  // Filled when save() detects duplicate part numbers; the modal then drives a
  // "Save anyway" path that bypasses the check.
  const [dupConfirm, setDupConfirm] = useState<DuplicatePartGroup[] | null>(null);
  // Serial-rule violations (DDR5 requires serials; serial count must equal
  // qty) caught at save time — shown as a blocking dialog, nothing persists.
  const [serialIssues, setSerialIssues] = useState<SerialLineIssue[] | null>(null);
  // Holds the answer callback while the "this returns the order to Draft"
  // warning is up; acknowledging once covers the rest of the visit.
  const [revertConfirm, setRevertConfirm] = useState<((ok: boolean) => void) | null>(null);
  const [revertAcked, setRevertAcked] = useState(false);
  // The purchaser's unreviewed changes, shown to a manager opening the order.
  const [pendingRevert, setPendingRevert] = useState(order.pendingRevert ?? []);

  useEffect(() => {
    let alive = true;
    loadWarehouses()
      .then(items => { if (alive) setWarehouses(items); })
      .catch(handleFetchError);
    return () => { alive = false; };
  }, []);

  // A manager may hand the PO to any other member — purchaser or manager —
  // (or take it back) at any stage short of Done; ownership drives commission
  // and "my orders".
  const [ownerId, setOwnerId] = useState(order.userId);
  // Whom to hand the PO to, and who paid its commission, are a manager's
  // picks; a purchaser's page offers neither.
  const members = useMemo(() => (isPurchaser ? [] : memberNames), [isPurchaser, memberNames]);
  const ownerDirty = ownerId !== order.userId;
  // The member list holds active members only; a deactivated owner still
  // needs a row so the select can show the order as-is. The signed-in user is
  // ensured too, so the list never loses "take it back" while it loads.
  const ownerOptions = useMemo(() => {
    const opts = members.map(m => ({ id: m.id, name: m.name }));
    const ensure = (id?: string, name?: string | null) => {
      if (!id || opts.some(o => o.id === id)) return;
      opts.unshift({ id, name: name ?? id });
    };
    ensure(order.userId, order.userName);
    ensure(user?.id, user?.name);
    return opts;
  }, [members, order.userId, order.userName, user?.id, user?.name]);
  // A payer that named the old owner follows the PO to the new one, as the
  // server moves it on save.
  const pickOwner = (id: string) => {
    if (payment === 'self') setPaidByUserId(p => payerAfterOwnerChange(p, ownerId, id));
    setOwnerId(id);
  };
  // Who the Cost Payment tab's Paid by may name: the managers, the owner the
  // PO will have, the record.
  const payers = payerChoices(
    memberNames, { id: ownerId, name: ownerOptions.find(o => o.id === ownerId)?.name ?? order.userName },
    order.paidBy ?? null, ownerDirty ? order.userId : undefined,
  );
  const payerDraft = costPayerDraft({ payment, paidByUserId }, { ownerId, paidBy: order.paidBy ?? null }, payers);
  // Only a manager handles the commission money — the server refuses anyone else.
  const managers = useMemo(
    () => members.filter(m => m.role === 'manager').map(m => ({ id: m.id, name: m.name })),
    [members],
  );
  const canView = useCan();
  const commissionPayments = useCommissionPayments(order.id, !isPurchaser, {
    previewing: !!user?.preview, readable: canView('rmb.view') && canView('payments.view'),
  });
  const commissionPaidBy = useCommissionPaidBy({
    orderId: order.id,
    paidBy: order.commissionPaidBy ?? null,
    managers,
    me: user ? { id: user.id, name: user.name } : null,
    onMutated: () => setActivityKey(k => k + 1),
  });
  // A commission booked in Accounting names its manager as the payer when
  // nobody was on file; the server says so, and the tab takes it as is.
  const onAccountingRecorded = (r: SavedEntry) => {
    commissionPayments.reload();
    if (r.created && r.kind === 'commission' && r.direction === 'out') void askDoneAfterCommission();
    if (r.commissionPaidBy === undefined) return;
    commissionPaidBy.sync(r.commissionPaidBy);
    setActivityKey(k => k + 1);
  };

  // A patch of `_` bookkeeping alone (the part # question's answer) changes
  // nothing Save would write, so it must not count as an edit: on a
  // submitted PO that would cost the purchaser the stage.
  const updateLine = (i: number, patch: Partial<EditLine>) =>
    setLines(ls => ls.map((l, j) => (j === i ? { ...l, ...patch, _dirty: l._dirty || patchEditsLine(patch) } : l)));

  const addLine = (cat: Category) => {
    setLines(ls => [...ls, { ...blankLine(cat), _dirty: true }]);
    setActiveIdx(lines.length);
  };

  const removeLine = (i: number) => {
    setLines(ls => (ls.length <= 1 ? ls : ls.filter((_, j) => j !== i)));
    setActiveIdx(idx => {
      if (lines.length <= 1) return null;
      if (i === idx) return null;
      if (idx != null && i < idx) return idx - 1;
      return idx;
    });
  };

  const marketFor = useMarketLookup(lines.map(l => l.partNumber));

  // ── Category grouping ──────────────────────────────────────────────────
  // Only when the PO actually spans categories: a single-category order gets
  // one header restating a total the ledger already shows, which is noise.
  const groups = useMemo(() => groupLines(lines), [lines]);
  const grouped = useMemo(() => shouldGroup(lines), [lines]);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFold = (cat: string) => setFolded(prev => {
    const next = new Set(prev);
    if (next.has(cat)) next.delete(cat); else next.add(cat);
    return next;
  });

  // A link naming a product (`?line=22`, from the inventory lots or a sell
  // order) lands on its row: scrolled to and flagged for a few seconds. No
  // group starts folded, so the row is always there to land on.
  const [landingNo] = useState(readPoLineQuery);
  const [flashNo, setFlashNo] = useState(landingNo);
  useEffect(() => {
    if (landingNo == null) return;
    const frame = requestAnimationFrame(() => {
      document.querySelector(`[data-product-no="${landingNo}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    const timer = setTimeout(() => setFlashNo(null), 4000);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [landingNo]);

  // Which rows the table walks, and which the fold hides — see lib/lineGroups.
  // Kept out of the render so it can be tested without one.
  const rows = useMemo(
    () => displayRows(lines, groups, grouped, folded),
    [lines, groups, grouped, folded],
  );
  const groupByCat = useMemo(
    () => new Map(groups.map(g => [g.category, g])),
    [groups],
  );

  const groupHead = (category: string) => {
    const g = groupByCat.get(category);
    if (!g) return null;
    return (
      <tr className="grp-row" style={catTone(category)}>
        <td colSpan={8 + (canEditOrder ? 1 : 0) + (isManager ? 1 : 0)}>
          <button
            type="button"
            className="grp-hd"
            aria-expanded={!folded.has(category)}
            onClick={e => { e.stopPropagation(); toggleFold(category); }}
          >
            <span className={'grp-tw' + (folded.has(category) ? ' closed' : '')}>
              <Icon name="chevronDown" size={13} />
            </span>
            <span className="grp-chip">{category}</span>
            <span className="grp-meta">
              {g.products === 1
                ? t('historyLineCountOne', { n: g.products })
                : t('historyLineCountMany', { n: g.products })}
              {' · '}{t('grpUnits', { n: g.units.toLocaleString(locale) })}
              {g.unpriced > 0 && <span className="grp-unpriced"> · {t('grpUnpriced', { n: g.unpriced })}</span>}
            </span>
            <span className="grp-amt mono">{fmtUSD(g.goods, locale)}</span>
            <span className={'grp-pl mono ' + (g.profit > 0 ? 'pos' : g.profit < 0 ? 'neg' : 'muted')}>
              {g.profit ? (g.profit > 0 ? '+' : '−') + fmtUSD(Math.abs(g.profit), locale) : '—'}
            </span>
          </button>
        </td>
      </tr>
    );
  };

  const dupGroups = useMemo(() => findDuplicatePartNumbers(lines), [lines]);
  const products = useMemo(() => productCount(lines), [lines]);
  const newNos = useMemo(() => newOrdinals(lines), [lines]);
  // Lookup table keyed by line index → the other lines sharing its part #.
  // Drives the inline drawer warning.
  const dupByIdx = useMemo(() => duplicatesByIndex(dupGroups, lines), [dupGroups, lines]);

  const totals = useMemo(() => {
    // An unpriced line still costs what it cost; it just earns nothing yet.
    let qty = 0, cost = 0;
    for (const l of lines) {
      const q = Number(l.qty) || 0;
      qty += q;
      cost += q * (Number(l.unitCost) || 0);
    }
    // The priced subset — what can actually contribute to a realised
    // commission — through the rule the capture screen and the cost tape use.
    const priced = pricedTotals(lines);
    return {
      qty, cost, revenue: priced.revenue,
      pricedCount: priced.count, pricedProfit: priced.profit, pricedCost: priced.cost,
      unpriced: priced.unpriced,
    };
  }, [lines]);

  const statusDirty = status !== savedStatus;
  const linesDirty = lines.some(l => l._dirty) || lines.length !== persistedIds.length;
  const notesDirty = (notes || '') !== (order.notes || '');
  const warehouseDirty = (warehouseId || '') !== (order.warehouse?.id ?? '');
  const paymentDirty = payment !== order.payment;
  // Same for the payer: only a self-paid order names one.
  const payerDirty = payerDraft.dirty;
  // '' = explicitly unset (null). Non-numeric intermediate input (e.g. "5e")
  // must NOT be treated as a change — the same guard the other-fees field uses.
  const parsedCommission =
    commissionPct.trim() === '' ? null : Number(commissionPct);
  const commissionValid =
    parsedCommission === null || Number.isFinite(parsedCommission);
  const commissionRateValue =
    parsedCommission === null ? null : parsedCommission / 100;
  // null (unset) and 0 are equivalent — both yield zero commission — so
  // opening an order with a null DB rate at the default 0% UI value isn't
  // flagged as a pending change. Compared in basis points (`rateEq`): a plain
  // !== called orders at rates like 0.0035 dirty on open.
  const commissionDirty = commissionValid
    && !rateEq(commissionRateValue ?? 0, order.commissionRate ?? 0);
  // Non-numeric intermediate input ("5e") must not read as a change.
  const parsedOtherFees = parseFeeInput(otherFeesInput);
  // Compared in cents, not as raw floats: the input is seeded from
  // `toFixed(2)` and a plain !== on floats would call an untouched order
  // dirty on mount — which costs a purchaser the stage for opening the page.
  // The column is NUMERIC(12,2); that is the precision a change has to show
  // up at.
  const otherFeesDirty = !feeEq(parsedOtherFees, order.otherFees);
  const otherFeesNoteDirty = otherFeesNote.trim() !== (order.otherFeesNote ?? '');
  const paypalDirty = paypalTxn !== (order.paypalTxnId ?? '');
  const sourceDirty = (source ?? '') !== (order.source ?? '');
  const deliveryDirty = (delivery ?? '') !== (order.handoffMethod ?? '');
  // The collector only counts on a pickup, the box only on a label — the
  // server NULLs and unlinks the other side on a flip, which deliveryDirty
  // already covers.
  const byUserDirty = delivery === 'pickup' && byUserId !== (order.handoffBy?.id ?? '');
  const trackingDirty = delivery === 'label' && tracking.tn !== ''
    && (tracking.tn !== (pkg?.trackingNumber ?? '') || (tracking.carrier ?? '') !== (pkg?.carrier ?? ''));
  // A number the page cannot send yet — bad shape, or an ambiguous one with
  // no carrier picked. Save must not report success and drop it on the floor.
  const trackingIncomplete = trackingDirty && (!tracking.valid || !tracking.carrier);

  // The goods total is no longer editable here: it is the sum of the lines, and
  // anything paid on top of the goods is the fee — so line costs + fee is what
  // the purchaser actually paid, with nothing to reconcile between two fields.
  //
  // The stored total is read straight off the record, never round-tripped
  // through form state, because no control on this page can change it. Whether
  // it is a negotiated lot price worth preserving or just a mirror of the lines
  // is settled ONCE, against the subtotal the order arrived with — the same
  // instant the backend settles it (services/orderGoodsTotal.ts). Judge it
  // against the live sum instead and every unit-cost edit turns the mirror into
  // a fake override: the tape, the footer and the commission preview all freeze
  // on the figure the page opened with, while the save that follows stores the
  // new one. A real negotiated price does stay pinned, and the tape and footer
  // say so rather than leaving the arithmetic looking wrong.
  const loadedLineSubtotal = useMemo(
    () => order.lines.reduce((sum, l) => sum + l.qty * l.unitCost, 0),
    [order.lines],
  );
  const storedGoods = useMemo(
    () => readStoredGoodsTotal(order.totalCost, loadedLineSubtotal),
    [order.totalCost, loadedLineSubtotal],
  );
  // The label and the reset button take the server's word: the lines here
  // carry what is left, the verdict is on what was bought, and a partly sold
  // PO would otherwise read as negotiated.
  const goodsOverridden = order.goodsFollowsLines !== undefined
    ? !order.goodsFollowsLines
    : storedGoods.negotiated;
  // A pinned total is a negotiated lot price until a manager says it is stale;
  // nothing on this page can tell the two apart.
  const [followingLines, setFollowingLines] = useState(false);
  const followLines = async () => {
    if (!onReload) return;
    setFollowingLines(true);
    try {
      await followLineTotal(order.id);
      await onReload();
    } catch (e) {
      showErrorDialog((e as { message?: string })?.message ?? t('poFollowLineTotalFailed'));
    } finally {
      setFollowingLines(false);
    }
  };

  // Derived values for the side Payment-detail panel.
  // Self pay → the purchaser is reimbursed for what they paid out of pocket
  // (effectiveTotalCost) AND earns commission on profit. Company pay → only
  // the commission on profit. When the order carries a negotiated goods total,
  // that price is the authoritative goods cost for EVERY part of the formula
  // — including (Revenue − Cost), so the commission preview reconciles cleanly
  // with the Self-pay reimbursement instead of mixing two cost figures. Fees
  // land on top of it, so they reduce profit and therefore commission.
  const cost = poEffectiveCost({
    lineSubtotal: totals.cost,
    totalCostOverride: storedGoods.override,
    otherFees: parsedOtherFees,
  });
  const effectiveTotalCost = cost.total;
  // Against the page's live cost, as the tape reads it: a fee typed to cover
  // the gap clears the warning before Save, and Save writes it before moving.
  const payGap = paymentGap(order.linkedPaid, cost.total, payment);
  const effectiveProfit = totals.revenue - effectiveTotalCost;
  const commissionRateApplied = commissionRateValue ?? 0;
  const { selfReimbursed, reimbursedTo } = payerDraft;
  const earnings = earningsSplit({
    revenue: totals.revenue, cost: effectiveTotalCost, rate: commissionRateApplied,
    unpriced: totals.unpriced, selfReimbursed,
  });

  // Unsaved edits by section — the tabs' blue dots and the footer's count.
  // "products" is the items card above the tabs: no tab, but it counts.
  const dirtyBy = {
    products: linesDirty || otherFeesDirty || otherFeesNoteDirty,
    delivery: warehouseDirty || sourceDirty || deliveryDirty || byUserDirty || trackingDirty,
    payment: paymentDirty || payerDirty || paypalDirty,
    commission: commissionDirty || ownerDirty,
    notes: notesDirty,
  };
  const editsDirty = Object.values(dirtyBy).some(Boolean);
  const dirty = statusDirty || editsDirty;
  // Unsaved edits ask before the page is left: Escape, Back and the footer's
  // Cancel all just closed it, edits and all.
  useUnsavedGuard(dirty);
  const leave = () => { void confirmDiscard().then(ok => { if (ok) onCancel(); }); };

  // Escape closes the drawer; if none open, leaves the page. The page mounts
  // before any of its dialogs, so each one sits above this on the Escape stack
  // and a press inside a dialog never reaches the page.
  useEscapeKey(() => {
    if (activeIdx !== null) setActiveIdx(null);
    else leave();
  });
  // What the backend reads as a change to the order itself — the set that
  // sends a purchaser's submitted order back to Draft. A note is not one.
  const materialDirty =
    linesDirty || warehouseDirty || paymentDirty || payerDirty || otherFeesDirty
    || otherFeesNoteDirty || paypalDirty || sourceDirty || deliveryDirty || byUserDirty || trackingDirty;

  // What still stands between this Draft and In Transit — the one rule every
  // surface shares (lib/poReadiness.ts), the form's values overlaid on the
  // server's list for the sections the user has touched. "Touched" is wider
  // than the Save dirt: a screenshot dropped through the proof hook and a
  // line priced through the drawer's Confirm line are already written, so
  // the page is clean, but `order.blockers` predates them — the form has to
  // speak for those sections or the row keeps asking for what is on file.
  const proofChanged =
    proof.chatAtts.length !== (order.statusMeta?.['Submission']?.attachments ?? []).length
    || proof.proofAtts.length !== (order.statusMeta?.['Payment']?.attachments ?? []).length;
  const linesDiverged = lines.length !== order.lines.length || totals.cost !== loadedLineSubtotal;
  const readiness = poReadiness({
    rules: {
      warehouseId, source, delivery, byUserId, trackingValid: tracking.valid, carrier: tracking.carrier,
      paidBy: payment, method: paymentMethod, txnId: paypalTxn,
      chatAttachmentCount: proof.chatAtts.length,
      proofAttachmentCount: proof.proofAtts.length,
      saved: order,
    },
    lines: { count: lines.length, goods: cost.goods, everSubmitted: order.everSubmitted === true, zeroCost: zeroCostLines(lines).length },
    commission: isPurchaser ? null : { rate: commissionRateValue },
    serverBlockers: savedStatus === 'Draft' ? order.blockers : null,
    dirty: {
      ...dirtyBy,
      products: dirtyBy.products || linesDiverged,
      payment: dirtyBy.payment || proofChanged,
    },
  });

  // A company-paid PO names the payment that funded it before it leaves Draft.
  // The server decides whether the rule governs this order (its cutoff lives in
  // the DB), and refuses the advance regardless — this only saves the
  // round-trip. `=== true` deliberately: an older backend omits the field.
  // The local method decides, not only the saved one: a manager who picks
  // Cash and stage-jumps in one Save must not be held for an id the server
  // will not ask for once the PATCH lands. The saved verdicts were computed
  // for the saved paid-by and method, though — one about the other path says
  // nothing, so a flip blocks and the server judges.
  // Only the proof rules: the facts (source, delivery, tracking, method)
  // are the checkpoint's to collect, and a manager's stage-jump through Save
  // is not held to them — exactly what the server enforces on /advance.
  const leavingDraft = statusDirty && status !== 'Draft';
  const proofBlockedKey = leavingDraft
    ? readiness.find(r => r.tab === 'payment')?.needKeys.find(k => PROOF_KEYS.has(k)) ?? null
    : null;
  const txnBlocked = proofBlockedKey === 'poTxnRequired';
  const cashShotBlocked = proofBlockedKey === 'hoNeedCashShot' || proofBlockedKey === 'hoNeedChatShot';

  // A cost is asked of a line that is new or that the user touched. Hundreds
  // of legacy lines sit at $0 (and lot-priced POs keep theirs there on
  // purpose); Save checks every line, so demanding a cost of an untouched
  // one would lock those orders against any edit.
  const costRequired = (l: EditLine) => !l._id || !!l._dirty;
  // A line already on the PO may be counted down to 0; a new one needs 1.
  // A typed $0 cost is an answer (asked about when the PO leaves Draft); a
  // blank one is still missing. The identity fields follow the cost: a line
  // saved before today's rule is asked for them once someone edits it.
  const lineRule = (l: EditLine) =>
    lineRequirements(l, { requireCost: costRequired(l), requireSpecs: costRequired(l), allowZeroQty: !!l._id, allowZeroCost: true });
  const lineReady = (l: EditLine) => lineRule(l).ready;
  // Line readiness gates only the saves that actually write lines. A note-only
  // save or a stage move sends none, so an incomplete legacy line must not
  // block it — the purchaser can't fix that line at this stage anyway.
  const canSave =
    dirty && !saving && !txnBlocked && !cashShotBlocked && !trackingIncomplete
    && (!orderLocked || (canReopen && statusDirty) || (paymentReview && (linesDirty || commissionDirty || notesDirty)))
    && (!canEditOrder || !linesDirty || lines.every(lineReady));

  // Localized "Brand, Quantity" list of what a line is still waiting on. The
  // capture screen asks the same question, and used to name the same blank
  // field by a different word.
  const missingNamesFor = (l: EditLine): string | null =>
    missingFieldNames(lineRule(l).missingKeys, t, lang);

  // Serial rules fire only where the backend's will: on new lines, and on
  // edits that change serial/qty/generation from what the server holds.
  // Untouched legacy serial-less lines stay saveable for price/status.
  const originalById = useMemo(() => {
    const m = new Map<string, EditLine>();
    for (const ol of order.lines) m.set(ol.id, orderLineToEditLine(ol));
    return m;
  }, [order.lines]);
  // The final sell price is read straight off the server line: it is derived
  // from sell orders, never edited here, so it stays out of EditLine.
  const serverLineById = useMemo(
    () => new Map(order.lines.map(ol => [ol.id, ol] as const)),
    [order.lines],
  );
  const foundBySource = useMemo(() => {
    const m = new Map<string, { qty: number; notes: string[] }>();
    for (const f of order.found ?? []) {
      const e = m.get(f.sourceLineId) ?? { qty: 0, notes: [] };
      e.qty += f.qty;
      if (f.note) e.notes.push(f.note);
      m.set(f.sourceLineId, e);
    }
    return m;
  }, [order.found]);
  const activeLine = activeIdx !== null ? lines[activeIdx] : undefined;
  const activeShippedOn = lineShippedOn(activeLine?._id ? serverLineById.get(activeLine._id) : undefined);
  const changesSerialFields = (l: EditLine): boolean => {
    const o = l._id ? originalById.get(l._id) : undefined;
    if (!o) return true;
    return (l.generation ?? null) !== (o.generation ?? null)
      || Number(l.qty) !== Number(o.qty)
      || (l.serialNumber ?? '') !== (o.serialNumber ?? '');
  };
  const serialIssueFor = (l: EditLine) => (changesSerialFields(l) ? serialIssue(l) : null);

  // Everything standing between the user and a save, one entry per problem.
  // Save stays clickable while these exist: clicking opens a dialog listing
  // them, which beats a dead button next to a hint that's easy to miss.
  // A clean page is the exception — there is nothing to fix, and a live
  // Save after a stage move reads as "click again to keep it" — so the
  // footer greys it out and the entry here becomes its tooltip.
  const saveBlockers: string[] =
    saving || canSave  ? []
  : isArchived         ? [t('saveBlockedArchived')]
  : orderLocked        ? [t('saveBlockedLocked')]
  : !dirty             ? [t('saveBlockedNoChanges')]
  : proofBlockedKey    ? [t(proofBlockedKey)]
  : trackingIncomplete ? [t(tracking.valid ? 'hoNeedCarrier' : 'hoNeedTracking')]
  : lineBlockerMessages(lines, t, lineReady, missingNamesFor);

  // A stage move sits in `status` only while Save writes it (moveTo). Every
  // exit that doesn't write it takes it back, so the page never rests on a
  // stage the order isn't at — nor offers the step after it.
  const takeBackMove = () => { if (statusDirty) setStatus(savedStatus); };

  const attemptSave = () => {
    if (saving) { takeBackMove(); return; }
    if (saveBlockers.length) {
      takeBackMove();
      showErrorDialog(t('errCantSaveMsg'), saveBlockers, t('errCantSaveTitle'));
      return;
    }
    void save();
  };

  // True when it wrote the stage move.
  // `saveLines` is passed in when Save just answered for some: state lags them.
  const doSave = async (saveLines: EditLine[] = lines): Promise<boolean> => {
    // A manager moving an order someone else manages is asked first whether to
    // take it over. Cancel stops the whole save — the move is part of it.
    const asks = statusDirty && !isPurchaser;
    // Approving for payment is the move that matters: into Ready to Pay or
    // past it from before it.
    const readyIdx = ORDER_STATUSES.indexOf('Ready to Pay');
    const stageIdx = (s: string) => ORDER_STATUSES.indexOf(s as typeof ORDER_STATUSES[number]);
    const approving = asks && stageIdx(savedStatus) < readyIdx && stageIdx(status) >= readyIdx;
    // A payment-section edit links or unlinks bank rows inside the PATCH (a
    // PayPal id reconciles; Cash or Self pay drops the id), so what the bank
    // paid is only known once it lands — that save asks between the PATCH and
    // the move.
    const gapAfterPatch = approving && dirtyBy.payment && canEditOrder;
    if (approving && !gapAfterPatch && !(await mismatch.confirm(order.id, payGap))) return false;
    const answer = asks ? await takeover.ask(order) : null;
    if (asks && answer === null) return false;
    // A manager's move. False when the server named a new manager and the
    // second question was cancelled: the rest of the save stands and the move
    // is taken back.
    // Named with the stage this page shows, so a page that sat open while
    // someone else moved the order can't jump it from where it is now.
    const moveAsManager = (toStage: string | undefined) =>
      takeover.advance(order, { toStage, fromStage: lifecycleOf(savedStatus) }, answer!);
    let moved = false;
    setSaving(true);
    try {
      // Past the purchaser's edit window only the note is theirs to change;
      // sending the line/pricing keys too would trip the backend's 403. A
      // stage move with nothing else to write takes the same road: /advance
      // alone, not a PATCH that re-checks every line for a move that writes
      // none. Photos still waiting on a line keep the long road, which
      // uploads them before the page goes.
      if (!canEditOrder || (!editsDirty && retryablePhotos === 0)) {
        // Before /advance, so a stage move never steps on unsaved prices.
        // Sequential, and each line is marked clean as it lands, so a retry
        // after a mid-loop failure re-sends only what didn't.
        let pricesWritten = false;
        if (paymentReview) {
          for (const l of saveLines) {
            if (!l._id || !l._dirty) continue;
            const sp = l.sellPrice == null || l.sellPrice === '' ? null : Number(l.sellPrice);
            // A price typed back to its old value would still log a 'priced'
            // event server-side.
            if (sp !== (serverLineById.get(l._id)?.sellPrice ?? null)) {
              await api.patch(`/api/inventory/${l._id}`, { sellPrice: sp });
              pricesWritten = true;
            }
            setLines(ls => ls.map(x => (x._id === l._id ? { ...x, _dirty: false } : x)));
          }
        }
        // The rate is the one order field a closed book takes besides the note.
        const rateWritten = paymentReview && commissionDirty;
        if (notesDirty || rateWritten) {
          await api.patch(`/api/orders/${order.id}`, {
            notes: notesDirty ? notes : undefined,
            commissionRate: rateWritten ? commissionRateValue : undefined,
          });
        }
        // Manager reopening a Done order — the one stage move a closed order
        // accepts. /advance cascades line statuses server-side, so no line
        // patch is needed alongside it.
        if (statusDirty && !isPurchaser) {
          if (!(await moveAsManager(lifecycleOf(status)))) return false;
          setSavedStatus(status);
          moved = true;
          if (onReload) {
            window.__showToast?.(t('eoSavedToast', { id: order.id }), 'success');
            await onReload();
            return true;
          }
        }
        // Stay on the PO: the manager is mid-review and wants to see the
        // commission the new prices or rate project.
        if ((pricesWritten || rateWritten) && onReload) {
          window.__showToast?.(t('eoSavedToast', { id: order.id }), 'success');
          await onReload();
          return moved;
        }
        onSaved(t('eoSavedToast', { id: order.id }));
        return moved;
      }
      const presentIds = new Set(saveLines.filter(l => l._id).map(l => l._id!));
      const removeLineIds = persistedIds.filter(id => !presentIds.has(id));
      const addedLines = saveLines.filter(l => !l._id);
      const r = await api.patch<{
        ok: true; addedLineIds: string[]; addedLineNos?: number[]; lifecycle: string; paymentsLinked?: number;
      }>(`/api/orders/${order.id}`, {
        notes:         notesDirty     ? notes                  : undefined,
        warehouseId:   warehouseDirty ? (warehouseId || null)  : undefined,
        payment:       paymentDirty   ? payment                : undefined,
        paidByUserId:  payerDirty     ? paidByUserId           : undefined,
        commissionRate: commissionDirty ? commissionRateValue : undefined,
        paypalTxnId:   paypalDirty     ? (paypalTxn || null)   : undefined,
        onBehalfOfUserId: ownerDirty ? ownerId : undefined,
        source:        sourceDirty   ? source                 : undefined,
        handoffMethod: deliveryDirty ? delivery               : undefined,
        handoffBy:     byUserDirty || (deliveryDirty && delivery === 'pickup') ? (byUserId || null) : undefined,
        ...(trackingDirty && tracking.carrier
          ? { trackingNumber: tracking.tn, carrier: tracking.carrier }
          : {}),
        otherFees:     otherFeesDirty ? parsedOtherFees : undefined,
        otherFeesNote: otherFeesNoteDirty ? (otherFeesNote.trim() || null) : undefined,
        // Only what was edited: the server takes a line's status from the
        // stage, never from here.
        lines: saveLines
          .filter(l => l._id && l._dirty)
          .map(l => editLineToPatch(l, statusDirty ? status : undefined)),
        addLines: addedLines.map(l => editLineToInsert(l, status)),
        removeLineIds: removeLineIds.length ? removeLineIds : undefined,
      });
      // addedLineIds comes back aligned 1:1 with the addLines we sent, so a
      // photo buffered against a line that had no id can finally reach it.
      // Before onSaved, which navigates away and takes the buffer with it.
      // addedLineNos the same way, with each new product's #.
      const idByCid = new Map<string, string>();
      const noByCid = new Map<string, number | undefined>();
      addedLines.forEach((l, i) => {
        if (r.addedLineIds[i]) idByCid.set(l._cid, r.addedLineIds[i]);
        noByCid.set(l._cid, r.addedLineNos?.[i]);
      });
      // Written back before anything can keep the user on this page: a second
      // save must patch these lines, not append them a second time.
      // What each written line now holds is the qty its next edit starts from.
      const sentQty = new Map(saveLines.filter(l => l._dirty || !l._id).map(l => [l._cid, Number(l.qty) || 0]));
      setLines(ls => ls.map(l => {
        const id = idByCid.get(l._cid);
        const loaded = sentQty.get(l._cid) ?? l._loadedQty;
        return id
          ? { ...l, _id: id, no: noByCid.get(l._cid), _dirty: false, _loadedQty: loaded }
          : (l._dirty ? { ...l, _dirty: false, _loadedQty: loaded } : l);
      }));
      setPersistedIds([...persistedIds.filter(id => presentIds.has(id)), ...idByCid.values()]);
      let stillQueued = 0;
      for (const [cid, newId] of idByCid) stillQueued += await flushPendingPhotos(cid, newId);
      // A photo picked for an existing line whose upload failed is queued too,
      // and this is its last chance before the page goes away.
      for (const l of saveLines) {
        if (l._id && photos.queuedFor(l._cid).length) {
          stillQueued += await flushPendingPhotos(l._cid, l._id);
        }
      }
      // Saving a transaction id reconciles the payment on the way past, and the
      // page is about to navigate away — so the toast is where the manager
      // finds out it happened.
      const msg = r.paymentsLinked ? t('eoPaymentLinkedToast', { id: order.id }) : t('eoSavedToast', { id: order.id });
      // The edits are written now, so a move cancelled past this point ends
      // the save like a plain one: on a page reloaded onto them, not one that
      // still offers them as unsaved.
      const dropMove = async (): Promise<false> => {
        if (stillQueued > 0) {
          setHeldAfterSave(true);
          showErrorDialog(t('linePhotoRetryHold', { n: stillQueued }));
        } else if (onReload) {
          window.__showToast?.(msg, 'success');
          await onReload();
        } else {
          onSaved(msg);
        }
        return false;
      };
      if (gapAfterPatch) {
        const fresh = (await api.get<{ order: Order }>(`/api/orders/${order.id}`)).order;
        if (!(await mismatch.confirm(order.id, paymentGap(fresh.linkedPaid, cost.total, payment)))) {
          return dropMove();
        }
      }
      // The stepper's stage lives on orders.lifecycle, which PATCH never
      // touches — only /advance moves it (and cascades the line statuses).
      // Without this the save returns 200, the lines flip, but the stage snaps
      // back on reload. Managers may jump straight to the target stage;
      // purchasers can only step forward and the backend rejects `toStage` for
      // them, so send an empty body to advance one stage.
      if (statusDirty) {
        if (isPurchaser) await api.post(`/api/orders/${order.id}/advance`, {});
        else if (!(await moveAsManager(lifecycleOf(status)))) return dropMove();
        setSavedStatus(status);
        moved = true;
      } else {
        applyLifecycle(r.lifecycle);
      }
      // The order is saved either way, but those Files exist nowhere else and
      // this page is the only thing holding them — leaving now would discard
      // them. Retry is in the footer.
      if (stillQueued > 0) {
        setHeldAfterSave(true);
        showErrorDialog(t('linePhotoRetryHold', { n: stillQueued }));
        return moved;
      }
      // A stage move is the news the status section exists to show: stay on
      // the page, on the new stage's panel. A plain save returns to the list
      // as it always has.
      if (moved && onReload) {
        window.__showToast?.(msg, 'success');
        await onReload();
        return true;
      }
      onSaved(msg);
    } catch (e) {
      // The order moved under the page: the stage this page would move it
      // from is gone, so the page is the thing to refresh.
      const now = readStageMoved(e);
      if (now !== null) {
        takeBackMove();
        showErrorDialog(t('poStageMovedReload', { id: order.id, s: poStageName(now, t) }));
        if (onReload) await onReload().catch(handleFetchError);
        return moved;
      }
      // Keep the editor open and the user's edits intact on failure — calling
      // onSaved here would navigate away and discard unsaved work.
      showErrorDialog(e instanceof Error ? e.message : t('saveFailed'));
    } finally {
      setSaving(false);
    }
    return moved;
  };

  // PATCH returns where the order ended up: a purchaser's material change sends
  // it back to Draft. Every write path has to take this, or the page keeps
  // showing the stage the order left and the stepper offers no way back.
  const applyLifecycle = (lifecycle: string | undefined) => {
    const next = lifecycle ? LIFECYCLE_STATUS[lifecycle] : undefined;
    if (!next || next === savedStatus) return;
    setStatus(next);
    setSavedStatus(next);
  };

  // The part # question for what Save writes without a Confirm line. An
  // answer is written to its line as it is given, so it stands when a later
  // question is cancelled.
  const partQ = usePartQuestion();
  const askPart = (l: EditLine, newNo: number | null | undefined) =>
    partQ.ask(l, lineRef({ no: l.no }, t, newNo));
  const answerPart = (l: EditLine, patch: Partial<EditLine>): EditLine => {
    const p = cascadePatch<EditLine>(l.category, l, patch);
    setLines(cur => cur.map(x => (x._cid === l._cid ? { ...x, ...p, _dirty: x._dirty || patchEditsLine(p) } : x)));
    return { ...l, ...p, _dirty: l._dirty || patchEditsLine(p) };
  };

  // A purchaser's first write to a submitted order costs it the stage, so ask
  // once per visit before any of the paths that write — Save, and the drawer's
  // own Confirm. Answering resolves whichever call is waiting.
  const askRevert = (material = true): Promise<boolean> => {
    if (!revertOnSave || revertAcked || !material) return Promise.resolve(true);
    return new Promise<boolean>(resolve => {
      setRevertConfirm(() => (ok: boolean) => {
        setRevertConfirm(null);
        if (ok) setRevertAcked(true);
        resolve(ok);
      });
    });
  };

  const save = async () => {
    let ls = lines;
    if (canEditOrder && linesDirty) {
      // What this save writes that no Confirm line asked about is asked here,
      // as that Confirm would have; cancelling a question stops the save.
      const asked = await settlePartQuestions(
        lines, (l, i) => askPart(l, newNos[i]), answerPart, l => !l._id || !!l._dirty);
      if (asked.unsettled.length) { takeBackMove(); return; }
      ls = asked.lines;
      // A value taken from the part # can clear one the cascade rules out.
      const after = lineBlockerMessages(ls, t, lineReady, missingNamesFor);
      if (after.length) {
        takeBackMove();
        showErrorDialog(t('errCantSaveMsg'), after, t('errCantSaveTitle'));
        return;
      }
    }
    const issues = ls
      .map((l, i) => ({ line: lineRef(l, t, newNos[i]), label: l.partNumber || itemType(l), issue: serialIssueFor(l) }))
      .filter((x): x is SerialLineIssue => x.issue !== null);
    if (issues.length) {
      takeBackMove();
      setSerialIssues(issues);
      return;
    }
    // A duplicate this save doesn't write isn't news.
    const dups = ls === lines ? dupGroups : findDuplicatePartNumbers(ls);
    if (linesDirty && dups.length > 0) {
      setDupConfirm(dups);
      return;
    }
    if (!(await askRevert(materialDirty))) return;
    if (!(await doSave(ls))) takeBackMove();
  };

  // Drawer "Confirm line" writes that one line straight to the DB instead of
  // parking it in local state until Save. Closing the tab after confirming
  // therefore loses nothing — matching what Confirm already means on the
  // new-order screen. Save still exists for order-level fields and the stage.
  // Throws on failure so the drawer keeps itself open and shows the reason.
  const confirmLine = async (i: number): Promise<void> => {
    const l = lines[i];
    if (!l) return;
    // Backstop for the drawer's own gate — this is the funnel every confirm
    // goes through, so the rule can't be routed around here.
    if (brandConfirmPending(l)) throw new Error(t('subConfirmBrandThis'));
    if (!lineReady(l)) throw new Error(t('subFillThisLine'));
    // Nothing to push for an untouched server line; skip the round trip.
    if (l._id && !l._dirty) return;
    const issue = serialIssueFor(l);
    if (issue) {
      setSerialIssues([{ line: lineRef(l, t, newNos[i]), label: l.partNumber || itemType(l), issue }]);
      // Thrown so the drawer keeps itself open for the fix.
      throw new Error(t('serialCheckTitle'));
    }
    // Confirm writes straight through, so the stage warning belongs here too —
    // but after the checks that can still abort, or a save that never happens
    // spends the once-per-visit acknowledgement.
    if (!(await askRevert())) throw new Error(t('revertWarnCancelled'));
    // Save stays off until the new line's id is back: it would send the line
    // again as new.
    setSaving(true);
    let r: { ok: true; addedLineIds: string[]; addedLineNos?: number[]; lifecycle: string };
    try {
      r = await api.patch(
        `/api/orders/${order.id}`,
        l._id
          ? { lines: [editLineToPatch(l)] }
          : { addLines: [editLineToInsert(l, status)] },
      );
    } finally {
      setSaving(false);
    }
    // A purchaser's confirm can send the order back to Draft. Without this the
    // page keeps showing the old stage, the stepper still offers only that
    // stage, and there is no way to re-submit short of a reload.
    applyLifecycle(r.lifecycle);
    const newId = l._id ?? r.addedLineIds[0];
    const no = l.no ?? r.addedLineNos?.[0];
    // By the row's own key: a row added or removed while the write was out
    // moves the index.
    setLines(ls => ls.map(x => (x._cid === l._cid
      ? { ...x, _id: newId, no, _dirty: false, _loadedQty: Number(l.qty) || 0 } : x)));
    if (!l._id && newId) {
      setPersistedIds(ids => [...ids, newId]);
      if (await flushPendingPhotos(l._cid, newId)) showErrorDialog(t('linePhotoUploadFailed'));
    }
    setActivityKey(k => k + 1);
    window.__showToast?.(t('drawerLineSaved', { line: lineRef({ no }, t) }), 'success');
  };

  const itemType = (l: EditLine) =>
      lineSpecLabel(l) ?? (l.description ?? '—');
  const itemSpec = (l: EditLine) =>
      l.category === 'RAM' ? [l.classification, l.rank, l.speed && (l.speed + 'MHz')].filter(Boolean).join(' · ')
    : l.category === 'SSD' ? [l.formFactor, l.health != null && (l.health + '%'), l.condition].filter(Boolean).join(' · ')
    : l.category === 'HDD' ? [l.interface, l.formFactor, l.health != null && (l.health + '%'), l.condition].filter(Boolean).join(' · ')
    : (l.condition ?? '');

  // ── The status section's model ──────────────────────────────────────────
  const currentIdx = ORDER_STATUSES.indexOf(status as typeof ORDER_STATUSES[number]);
  const viewStageId = view === null ? null
    : (lifecycleOf(view) as StageId | undefined) ?? null;
  // On a closed order every move is off except the manager's ways out of it
  // (REOPEN_TARGETS).
  const stepDisabled = (s: string) =>
    !allowedStatuses.includes(s)
    || (orderLocked && !(canReopen && REOPEN_TARGETS[savedStatus]?.includes(s)));
  // A stage move is written on the click — the stepper, the panel's button,
  // the look-back's Move back and the Done dialog all end here. It goes
  // through Save, so the page's other edits ride along and every question
  // and check Save makes still holds. Save reads the move off `status`, which
  // is why it runs a render later rather than here.
  const [moveQueued, setMoveQueued] = useState(false);
  const moveTo = (s: string) => {
    if (saving || statusDirty) return;
    setStatus(s);
    setMoveQueued(true);
  };
  useEffect(() => {
    if (!moveQueued) return;
    setMoveQueued(false);
    attemptSave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moveQueued]);
  // The move to a stage — the panel's button and the stepper's next step call
  // the same thing. A linked payment or legacy screenshot settles Done's
  // evidence prompt; leaving Draft is the checkpoint's job.
  const advanceTo = async (s: string) => {
    if (saving || statusDirty || stepDisabled(s)) return;
    if (s === 'Done') {
      try {
        if (proof.commissionAtts.length > 0 || await commissionPayments.check()) moveTo('Done');
        else setDoneDialogOpen(true);
      } catch (e) { handleFetchError(e); }
      return;
    }
    if (s === 'In Transit' && savedStatus === 'Draft') {
      // The checkpoint writes its own fields and advances in one call, so
      // unsaved page edits would be left behind — ask for the save first.
      if (dirty) { showErrorDialog(t('hoSaveFirst')); return; }
      // The cost is fixed on this page, not in the dialog, so it is asked about
      // here — and the server holds a $0 PO to the same answer. First submission
      // only: a PO an edit sent back to Draft re-submits as it was accepted. A
      // negotiated lot price is what those $0 lines cost.
      const zero = order.everSubmitted ? [] : zeroCostLines(lines);
      if (!(cost.goods > 0) && !order.everSubmitted && zero.length === 0) {
        showErrorDialog(t('poCostRequired'), undefined, t('errCantSubmitTitle'));
        return;
      }
      setZeroCostConfirmed(false);
      if (zero.length > 0 && !(goodsOverridden && cost.goods > 0)) { setZeroCostAsk(zero); return; }
      setHandoffOpen(true);
      return;
    }
    if (s === 'Ready to Pay' && savedStatus === 'Reviewing') {
      try {
        const r = await api.get<ChecksResponse>(`/api/orders/${order.id}/checks`);
        const progress = checkProgress(order.lines, r.lines);
        if (progress.checked < progress.total) { setUncountedAsk(progress); return; }
      } catch (e) { handleFetchError(e); return; }
    }
    moveTo(s);
  };
  // A commission payment just created is Done's evidence, so the next step is
  // offered on the spot. Only a paid-out entry or settled bank row counts, and
  // only one just paid out asks: a refund recorded on a PO that was paid
  // before is no reason to close it.
  const askDoneAfterCommission = async () => {
    if (savedStatus !== 'Ready to Pay' || stepDisabled('Done')) return;
    try {
      if (await commissionPayments.check()) setDoneAsk(true);
    } catch (e) { handleFetchError(e); }
  };
  // A drop on the PO board opens its step here, where this page's own checks
  // run: `?step=handoff` from Draft, `?step=done` from Ready to Pay. Read once.
  // Read without side effects: StrictMode calls an initializer twice.
  const [boardStep] = useState(() => readHashQuery().get('step'));
  const boardStepRan = useRef(false);
  useEffect(() => {
    if (boardStepRan.current || !boardStep) return;
    boardStepRan.current = true;
    const q = readHashQuery();
    q.delete('step');
    replaceHashQuery(q);
    if (boardStep === 'handoff' && savedStatus === 'Draft') void advanceTo('In Transit');
    else if (boardStep === 'done' && savedStatus === 'Ready to Pay') void advanceTo('Done');
    // advanceTo reads the page as it first renders; the step runs once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const openReview = () => {
    // The check replaces this page; unsaved edits would go with it.
    if (dirty) { showErrorDialog(t('bcSaveFirst')); return; }
    enterReview({
      id: order.id, lifecycle: lifecycleOf(savedStatus) ?? order.lifecycle,
      archived: isArchived, manager: order.manager,
    });
  };
  const nextStage = ORDER_STATUSES[currentIdx + 1] ?? null;
  const nextStep = nextStage ? {
    label: t('eoMarkAs', { s: nextStage }),
    onClick: () => advanceTo(nextStage),
    disabled: saving || statusDirty || stepDisabled(nextStage),
    hint: stepDisabled(nextStage)
      ? (isPurchaser ? t('eoStepLockedTooltip') : null)
      : nextStage === 'In Transit' ? t('eoNextInTransitHint') : null,
  } : null;
  // What each met readiness row reads back — the page's live values, so a
  // just-typed answer shows before it is saved.
  const collectorName = memberNames.find(m => m.id === byUserId)?.name ?? order.handoffBy?.name ?? null;
  const readySummaries: Partial<Record<ReadinessTab, string>> = {
    products: t('subUnitsCost', { n: totals.qty, cost: fmtUSD(cost.goods, locale) }),
    delivery: [
      source ? t(packageSourceLabelKey(source)) : null,
      warehouses.find(w => w.id === warehouseId)?.short ?? order.warehouse?.short ?? null,
      delivery === 'pickup' ? [t('hoPickup'), collectorName].filter(Boolean).join(' · ')
        : delivery === 'label' ? [tracking.carrier, tracking.tn].filter(Boolean).join(' ') : null,
    ].filter(Boolean).join(' · '),
    payment: [
      costPayerLabel({ payment, paidBy: payerDraft.payer }, t, true),
      payment === 'company' ? (paymentMethod === 'cash' ? t('hoMethodCash') : t('hoMethodPaypal')) : null,
      payment === 'company' && paymentMethod !== 'cash' ? paypalTxn.trim() || null : null,
    ].filter(Boolean).join(' · '),
    commission: [ownerOptions.find(o => o.id === ownerId)?.name ?? order.userName, `${commissionPct || '0'}%`].join(' · '),
  };
  // A readiness row is a link to what fixes it: the items card for products,
  // the tab (and its first field) for everything else.
  const goTo = (target: ReadinessTab) => {
    if (target === 'products') {
      tableScrollRef.current?.closest('.oe-items-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    setTab(target);
    const focusId = target === 'delivery' ? (source ? (delivery === 'label' ? 'oe-tracking' : 'oe-by') : 'oe-source')
      : target === 'payment' ? (payment === 'company' && paymentMethod !== 'cash' ? 'eo-txn' : 'eo-paidby')
      : 'eo-rate';
    requestAnimationFrame(() => {
      const el = document.getElementById(focusId) ?? document.getElementById('oe-tab-' + target);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) el.focus({ preventScroll: true });
    });
  };

  return (
    <>
      <div className="page-head" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <button
            onClick={leave}
            style={{
              background: 'none', border: 'none', padding: 0,
              color: 'var(--fg-subtle)', fontSize: 12.5,
              cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4,
              marginBottom: 6,
            }}
          >
            <Icon name="chevronLeft" size={12} /> {t('backToOrders')}
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h1 className="page-title" style={{ margin: 0 }}>{viewOnlyReview ? t('eoViewTitle') : t('editOrder')}</h1>
            <span className="mono" style={{
              fontSize: 13, fontWeight: 600, padding: '3px 9px',
              borderRadius: 5, background: 'var(--bg-soft)',
              border: '1px solid var(--border)', whiteSpace: 'nowrap',
            }}>{order.id}</span>
            {/* Where the PO stands, at the top: the stepper card that says so
                sits below the cost tape. */}
            <span className={'chip dot ' + statusTone(savedStatus)} style={{ whiteSpace: 'nowrap' }}>
              {poStageName(lifecycleOf(savedStatus) ?? order.lifecycle, t)}
            </span>
            {isArchived && <span className="chip muted">{t('archivedLowercaseChip')}</span>}
            <OrderCategoryChips categories={order.categories} max={3} />
          </div>
          <div className="page-sub" style={{ marginTop: 6 }}>
            {fmtDateShort(order.createdAt, locale)} · {t('submittedBy')} {order.userName.split(' ')[0]}{order.manager && <> · {t('poManager')} {order.manager.name.split(' ')[0]}</>} · {products === 1 ? t('historyLineCountOne', { n: 1 }) : t('historyLineCountMany', { n: products })}{!viewOnlyReview && <> · {t('editOrderSub')}</>}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignSelf: 'flex-start', flexWrap: 'wrap' }}>
          {/* The stage panel's own button, repeated where the eye lands. Only
              a move this viewer can make: a dead button here would read as a
              broken page. At Reviewing Review mode leads, so this one steps
              back. */}
          {nextStep && nextStage && !stepDisabled(nextStage) && (
            <button
              className={'btn' + (isManager && savedStatus === 'Reviewing' ? '' : ' accent')}
              onClick={nextStep.onClick}
              disabled={nextStep.disabled}
              title={nextStep.hint ?? undefined}
            >
              <Icon name="arrow" size={13} /> {nextStep.label}
            </button>
          )}
          {isManager && (
            // Leads at Reviewing, when the box is on the bench; still there
            // at every other stage for a recount. Hidden in purchaser preview,
            // which the box check route bounces.
            <button
              className={'btn' + (savedStatus === 'Reviewing' ? ' accent' : '')}
              onClick={openReview}
              title={t('bcOpenTip')}
            >
              <Icon name="package" size={13} /> {t('bcOpen')}
            </button>
          )}
          {canArchive && (
            isArchived ? (
              <button
                className="btn"
                style={{ color: 'var(--accent-strong)', borderColor: 'var(--accent)' }}
                disabled={archiving}
                onClick={async () => {
                  setArchiving(true);
                  try {
                    await unarchiveOrder(order.id);
                    onSaved(t('orderRestoredToast'));
                  } catch (e) {
                    handleFetchError(e);
                    setArchiving(false);
                  }
                }}
                title={t('eoUnarchiveTooltip')}
              >
                <Icon name="rotate" size={13} /> {archiving ? '…' : t('eoUnarchive')}
              </button>
            ) : (
              <button
                className="btn"
                onClick={() => setShowArchive(true)}
                title={t('eoArchiveTooltip')}
              >
                <Icon name="box" size={13} /> {t('archiveOrder')}
              </button>
            )
          )}
          {canDelete && (
            <button
              className="btn"
              style={{ color: 'var(--neg)', borderColor: 'var(--neg)' }}
              onClick={() => { setTypedId(''); setShowDelete(true); }}
            >
              <Icon name="trash" size={13} /> {t('deleteOrder')}
            </button>
          )}
        </div>
      </div>
      {reviewHold && !changeRequested && (
        <div className="card" style={{
          padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10,
          background: 'var(--bg-soft)', borderStyle: 'dashed',
        }}>
          <Icon name="eye" size={14} style={{ color: 'var(--fg-subtle)', flexShrink: 0 }} />
          <div style={{ flex: 1, fontSize: 12.5, color: 'var(--fg-muted)', lineHeight: 1.45 }}>
            <strong style={{ color: 'var(--fg)' }}>{t('lifecycleManagerLock')}</strong> · {t('eoReviewHoldBody')}
          </div>
          <button className="btn sm" onClick={() => setChangeRequested(true)}>
            <Icon name="edit" size={12} /> {t('eoRequestChange')}
          </button>
        </div>
      )}
      {isArchived && (
        <div className="card" style={{
          padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10,
          background: 'var(--bg-soft)', borderStyle: 'dashed',
        }}>
          <div style={{
            width: 28, height: 28, borderRadius: 6,
            background: 'oklch(0.96 0.04 295)', color: 'oklch(0.45 0.16 295)',
            display: 'grid', placeItems: 'center', flexShrink: 0,
          }}>
            <Icon name="box" size={14} />
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--fg-muted)', lineHeight: 1.45 }}>
            <strong style={{ color: 'var(--fg)' }}>{t('historyArchived')}</strong> · {t('eoArchivedBannerBody')}
          </div>
        </div>
      )}

      {/* --oe-rows mirrors the visible line count (capped at 10) so the activity
          log's max height tracks the item table — short table, short log. */}
      <div className="oe-body" style={{ ['--oe-rows' as string]: String(Math.min(lines.length, 10)) }}>
      <div className={'card oe-items-card' + (!canEditOrder ? ' order-readonly' : '')}>
        <div className="card-head">
          <div>
            <div className="card-title">{t('orderDetails')}</div>
            <div className="card-sub">{t('subOrderContainsMixed')}</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span className="chip mono">{t('subUnitsCost', { n: totals.qty, cost: fmtUSD(totals.cost, locale) })}</span>
            <span className="chip mono">{order.id} · {viewOnlyReview ? t('subStatusViewOnly') : t('subStatusEditing')}</span>
            {canEditOrder && (
              <span style={{ marginLeft: 'auto' }}><AddLineMenu onAdd={addLine} /></span>
            )}
          </div>
        </div>
        <div className="table-scroll" ref={tableScrollRef}>
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 28 }}>#</th>
                <th>{t('item')}</th>
                <th>{t('partNumber')}</th>
                <th className="num">{t('qty')}</th>
                <th className="num">{t('unitCost')}</th>
                <th className="num">{t('sellUnit')}</th>
                {isManager && <th className="num">{t('finalSellPrice')}</th>}
                <th className="num">{t('revenue')}</th>
                <th className="num">{t('profit')}</th>
                {canEditOrder && <th style={{ width: 40 }}></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ line: l, index: i, head, hidden }) => {
                const qty = Number(l.qty) || 0;
                const lCost = Number(l.unitCost) || 0;
                const sp = l.sellPrice == null || l.sellPrice === '' ? 0 : Number(l.sellPrice);
                const profit = qty * (sp - lCost);
                const lossy = sp > 0 && sp < lCost;
                const server = l._id ? serverLineById.get(l._id) : undefined;
                const finalPrice = server?.finalSellPrice ?? null;
                const finalQty = server?.finalSoldQty ?? null;
                const shippedOn = lineShippedOn(server);
                const filled = lineIsNamed(l);
                const isActive = i === activeIdx;
                // A folded group still emits its header row, just none of its
                // lines — otherwise the group would vanish along with them.
                // Every member drops out, not only the one carrying the head.
                if (hidden) {
                  return head ? <Fragment key={'g-' + head}>{groupHead(head)}</Fragment> : null;
                }
                // Rows open the drawer at every stage — a locked order gets a
                // read-only drawer, not an unreachable one.
                return (
                  <Fragment key={l._id ?? l._cid}>
                  {head && groupHead(head)}
                  <tr
                    className="row-hover"
                    data-product-no={l.no ?? undefined}
                    style={{
                      cursor: 'pointer',
                      background: isActive ? 'var(--accent-soft)'
                        : flashNo != null && l.no === flashNo ? 'var(--warn-soft)' : undefined,
                      transition: 'background-color 0.6s',
                    }}
                    onClick={() => setActiveIdx(i)}
                  >
                    <td className="mono" style={{ color: isActive ? 'var(--accent-strong)' : 'var(--fg-subtle)', fontWeight: isActive ? 600 : 400 }}><ProductNo no={l.no} newNo={newNos[i]} /></td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        {(() => {
                          // Any line may carry photos now, not just the RAM
                          // ones an AI scan happened to produce. Shows the
                          // first with a +N when there are more.
                          const shots = linePhotos(l);
                          if (!shots.length) return null;
                          return (
                            <button
                              type="button"
                              onClick={e => { e.stopPropagation(); setLightboxUrl(shots[0].url); }}
                              title={t('linePhotos')}
                              style={{
                                width: 40, height: 40, borderRadius: 8, flexShrink: 0, position: 'relative',
                                border: '1px solid var(--border)', overflow: 'hidden',
                                padding: 0, background: 'var(--bg-soft)', cursor: 'pointer',
                              }}
                            >
                              <img
                                src={shots[0].url}
                                alt={t('linePhotos')}
                                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                              />
                              {shots.length > 1 && (
                                <span style={{
                                  position: 'absolute', right: 0, bottom: 0,
                                  background: 'rgba(15,23,42,0.72)', color: 'white',
                                  fontSize: 9, fontWeight: 700, padding: '1px 4px',
                                  borderTopLeftRadius: 5,
                                }}>+{shots.length - 1}</span>
                              )}
                            </button>
                          );
                        })()}
                        <div style={{ minWidth: 0 }}>
                          {filled ? (
                            <>
                              <div style={{ fontWeight: 500 }}>{itemType(l)}</div>
                              <div style={{ fontSize: 11, color: 'var(--fg-subtle)' }}>{itemSpec(l)}</div>
                              {shippedOn.length > 0 && (
                                <LineHeldChips holders={shippedOn} t={t} style={{ marginTop: 4 }} />
                              )}
                              {l._id && foundBySource.has(l._id) && (
                                <span
                                  className="chip warn found-chip stacked"
                                  title={foundBySource.get(l._id)!.notes.join(' · ') || undefined}
                                >
                                  {t('poFoundChip', { n: foundBySource.get(l._id)!.qty })}
                                </span>
                              )}
                            </>
                          ) : (
                            <span className="muted" style={{ fontStyle: 'italic' }}>
                              {isActive ? t('subEditingFill') : t('subNotFilled')}
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="mono muted" style={{ fontSize: 11 }}>{l.partNumber || '—'}</td>
                    <td className="num mono">{qty}</td>
                    <td className="num mono">{l.unitCost === '' || l.unitCost == null ? '—' : fmtUSD(lCost, locale)}</td>
                    <td className="num mono">{sp ? fmtUSD(sp, locale) : '—'}</td>
                    {isManager && (
                      <td className="num mono">
                        {finalPrice != null ? fmtUSD(finalPrice, locale) : '—'}
                        {finalPrice != null && finalQty != null && finalQty !== qty && (
                          <span className="muted" style={{ marginLeft: 4, fontSize: 11 }}>×{finalQty}</span>
                        )}
                      </td>
                    )}
                    <td className="num mono">{sp && qty ? fmtUSD(sp * qty, locale) : '—'}</td>
                    <td className={'num mono ' + (sp ? (profit >= 0 ? 'pos' : 'neg') : 'muted')}>
                      {sp ? fmtUSD(profit, locale) : '—'}
                      {lossy && <Icon name="alert" size={11} style={{ marginLeft: 4, color: 'var(--warn)' }} />}
                    </td>
                    {canEditOrder && (
                      <td>
                        <button
                          className="btn icon sm"
                          onClick={e => { e.stopPropagation(); removeLine(i); }}
                          title={shippedOn.length ? lineHeldTitle(t, shippedOn) : t('poRemoveProduct')}
                          disabled={lines.length <= 1 || shippedOn.length > 0}
                          style={lines.length <= 1 || shippedOn.length > 0 ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
                        >
                          <Icon name="trash" size={12} />
                        </button>
                      </td>
                    )}
                  </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        {/* The PO's money as a receipt — see components/CostTape. The fee is
            the one editable cell in it: a cost that never was a line. */}
        <div className="oe-items-foot">
          <CostTape
            groups={groups}
            grouped={grouped}
            lineCount={lines.length}
            productCount={products}
            units={totals.qty}
            goods={cost.goods}
            fees={parsedOtherFees}
            total={effectiveTotalCost}
            revenue={totals.revenue}
            pricedCost={totals.pricedCost}
            pricedProfit={totals.pricedProfit}
            pricedCount={totals.pricedCount}
            locale={locale}
            showRealized={isManager}
            realized={order.realized ?? null}
            commissionRate={order.commissionRate}
            goodsNote={goodsOverridden ? (
              <span style={{ color: 'var(--accent-strong)', fontWeight: 500 }}>
                {' · '}{t('poNegotiatedLot')}
                {isManager && onReload && (
                  <>
                    {' · '}
                    <button
                      type="button"
                      className="btn sm ghost"
                      style={{ padding: '0 6px', minHeight: 0, height: 20, fontSize: 11.5 }}
                      disabled={followingLines}
                      title={t('poFollowLineTotalHint')}
                      onClick={() => { void followLines(); }}
                    >
                      {t('poFollowLineTotal')}
                    </button>
                  </>
                )}
              </span>
            ) : undefined}
            feeField={canEditOrder ? (
              <span style={{ position: 'relative', display: 'inline-block' }}>
                <span className="mono oe-ledger-currency" aria-hidden="true">$</span>
                <input
                  id="oe-other-fees"
                  // Its visible label is a receipt row inside CostTape, not a
                  // <label>, so the field is unnamed without this.
                  aria-label={t('otherFees')}
                  className="input mono tape-money"
                  type="number"
                  min={0}
                  step="0.01"
                  value={otherFeesInput}
                  placeholder="0.00"
                  onChange={e => setOtherFeesInput(e.target.value)}
                  onFocus={e => e.target.select()}
                  style={{ paddingLeft: 22 }}
                />
              </span>
            ) : undefined}
            feeNoteField={canEditOrder ? (
              <input
                className="input tape-note"
                type="text"
                maxLength={280}
                value={otherFeesNote}
                placeholder={t('otherFeesPh')}
                onChange={e => setOtherFeesNote(e.target.value)}
                aria-label={t('otherFeesNote')}
              />
            ) : (otherFeesNote.trim() ? <span className="muted" style={{ fontSize: 11.5 }}>{otherFeesNote.trim()}</span> : undefined)}
          />
        </div>
      </div>

      {/* ── Order status: the stepper and, under it, what the current stage is
          about — or what a finished stage recorded, when a reached step is
          clicked. The one section that is always visible. ── */}
      <div className="card oe-status-card">
        <div className="oe-status-head">
          <SectionHead icon="flag">
            {t('orderStatus')}
            <SoldBadge sold={order.sold} style={{ textTransform: 'none', letterSpacing: 0 }} />
            <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--fg-subtle)', fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>
              {view !== null
                ? t('eoLookingBack', { s: view })
                : t('eoStepperHint')}
            </span>
          </SectionHead>
          <div className="so-stepper">
            {ORDER_STATUSES.map((s, i) => {
              const active = s === status;
              const reached = currentIdx >= 0 && i < currentIdx;
              const isNext = i === currentIdx + 1;
              const movable = !stepDisabled(s);
              // Reached steps are always a look-back; the next step is the
              // move; anything further is locked — including the manager's
              // two-stage jump, which the panel's button never offered.
              const locked = !reached && !active && !(isNext && movable);
              const viewingThis = view === s;
              return (
                <Fragment key={s}>
                  <button
                    type="button"
                    className={'so-step' + (active ? ' active' : '') + (reached ? ' reached' : '')
                      + (locked ? ' locked' : '') + (viewingThis ? ' viewing' : '')}
                    onClick={() => {
                      if (reached) { setView(s); return; }
                      if (active) { setView(null); return; }
                      if (isNext && movable) advanceTo(s);
                    }}
                    disabled={locked}
                    title={reached ? t('eoLookbackTip', { s })
                      : active ? t('eoCurrentStage')
                      // A manager's next step is off only on an archived
                      // order; Ready to Pay → Done is a reopen target and
                      // Done has no next step.
                      : !movable
                        ? (isPurchaser ? t('eoStepLockedTooltip') : t('saveBlockedArchived'))
                        : isNext ? t('eoSetStatusTo', { s }) : t('eoStepLater')}
                  >
                    <span className="so-step-dot">
                      {reached ? <Icon name="check" size={10} stroke={3} /> : locked && !movable && isNext ? <Icon name="lock" size={10} /> : (i + 1)}
                    </span>
                    <span className="so-step-label">{s}</span>
                  </button>
                  {i < ORDER_STATUSES.length - 1 && (
                    <span className={'so-step-bar' + (i < currentIdx ? ' reached' : '')} />
                  )}
                </Fragment>
              );
            })}
          </div>
        </div>

        {view !== null && viewStageId ? (
          <StageLookback
            stage={view}
            stageId={viewStageId}
            currentStage={status}
            events={events.events}
            eventsLoaded={events.loaded}
            pkg={pkg}
            onBack={() => setView(null)}
            moveBack={!stepDisabled(view) && view !== status ? () => moveTo(view) : null}
            locale={locale}
          />
        ) : (
          <StagePanel
            status={status}
            order={order}
            readiness={savedStatus === 'Draft' ? readiness : []}
            summaries={readySummaries}
            onGoTo={goTo}
            next={nextStep}
            pkg={pkg}
            onRefreshPkg={() => void refreshPkg()}
            refreshState={refreshState}
            doneEvidence={(doneNote || doneAttachments.length > 0) && (
              <div style={{
                marginTop: 4, padding: '10px 12px', borderRadius: 8,
                background: 'var(--bg-elev)', border: '1px solid var(--border)',
                display: 'grid', gap: 8,
              }}>
                <div style={{
                  fontSize: 11, fontWeight: 600, color: 'var(--fg-subtle)',
                  textTransform: 'uppercase', letterSpacing: '0.06em',
                  display: 'flex', alignItems: 'center', gap: 6,
                }}>
                  <Icon name="paperclip" size={11} /> {t('poDoneEvidenceTitle')}
                </div>
                {doneNote && (
                  <div style={{ fontSize: 12.5, whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{doneNote}</div>
                )}
                {doneAttachments.map(a => (
                  <AttachmentChip
                    key={a.id}
                    a={a}
                    onRemove={!isPurchaser ? () => removeDoneAtt(a) : undefined}
                  />
                ))}
              </div>
            )}
            locale={locale}
          >
            {isPurchaser && orderLocked && (
              <div className="oe-banner">
                <Icon name="lock" size={13} />
                {effectiveStatus === 'Ready to Pay' ? t('eoReadyToPayNote') : t('eoReviewedByMgr')}
              </div>
            )}
            {revertOnSave && (
              <div className="oe-banner warn">
                <Icon name="rotate" size={13} />
                {t('revertHint')}
              </div>
            )}
            {payGap && <PaymentMismatchBanner orderId={order.id} gap={payGap} />}
          </StagePanel>
        )}
      </div>

      {/* ── Five tabs, one fact each. ── */}
      <OrderTabs
        tabs={tabs}
        tab={tab}
        onTab={setTab}
        counts={{ notes: submissionAtts.length || undefined, actions: recActions.open || undefined, activity: events.loaded ? events.events.length : undefined }}
        need={savedStatus === 'Draft' ? {
          delivery: readiness.some(r => r.tab === 'delivery' && !r.ok),
          payment: readiness.some(r => r.tab === 'payment' && !r.ok),
          commission: readiness.some(r => r.tab === 'commission' && !r.ok),
        } : {}}
        dirty={{ delivery: dirtyBy.delivery, payment: dirtyBy.payment, commission: dirtyBy.commission, notes: dirtyBy.notes }}
      >
        {{
          delivery: (
            <DeliveryTab
              source={source} onSource={setSource}
              warehouseId={warehouseId} onWarehouse={setWarehouseId}
              warehouses={warehouses}
              warehouseFallback={order.warehouse?.name ?? order.warehouse?.short ?? '—'}
              delivery={delivery} onDelivery={setDelivery}
              byUserId={byUserId} onByUser={setByUserId}
              members={memberNames}
              tracking={tracking}
              pkg={pkg}
              disabled={!canEditOrder}
              locale={locale}
            />
          ),
          payment: (
            <div className="oe-tabpad oe-pay">
              <PaymentFields
                paidBy={payment} paidByUserId={paidByUserId} payers={payers} onPaidBy={setPayer}
                method={paymentMethod}
                txnId={paypalTxn} onTxnId={setPaypalTxn}
                txnRequired={order.txnRequired === true}
                disabled={!canEditOrder}
                payerLocked={order.payerLocked === true}
                proof={proof}
                canEditProof={canAnnotate}
                idPrefix="eo"
                defaultPayerId={user?.id ?? null}
                linksPayment={isManager}
                sources={isManager ? {
                  // Bank payments linked to this PO on the Payments page;
                  // invisible until something links. Each side shows its own
                  // book only: the RMB entries a Business-paid PO voided are
                  // on the RMB Flow side.
                  business: (
                    <>
                      {showCostPicker(canEditOrder, costLink, costLinkKey) && (
                        <BankTxnLinkPicker orderId={order.id} kind="cost" sole onLinked={() => {
                          setCostLedgerKey(k => k + 1);
                          setActivityKey(k => k + 1);
                          // A reload remounts the page, which would drop
                          // unsaved edits; a clean page picks up the filled
                          // transaction id and the cleared blocker.
                          if (!dirty) void onReload?.();
                        }} />
                      )}
                      <PoPaymentsLedger key={costLedgerKey} scope={{ orderId: order.id, kind: 'cost' }} locale={locale}
                        // A ledger that could not be read shows the picker:
                        // the link itself refuses a second payment.
                        onLoaded={rows => setCostLink({ key: costLinkKey, linked: rows !== null && hasLiveCostPayment(rows) })} />
                    </>
                  ),
                  // The book refuses a PO saved as Business-paid, so the
                  // switch has to be saved before Record means anything.
                  rmb: order.payment === 'company' ? (
                    <>
                      <div className="acct-hint">{t('paySaveFirstRmb')}</div>
                      <AccountingCard scope={{ orderId: order.id, kind: 'purchase' }} />
                    </>
                  ) : (
                    <>
                      {rmbBankLinked != null && (
                        <div className="pay-bank-linked" role="status">
                          <span>{t('payBankLinkedOnRmb', { no: formatPaymentNo(rmbBankLinked) })}</span>
                          {canEditOrder && (
                            <button type="button" className="btn sm" onClick={() => setPayer('company', null)}>
                              {t('paySwitchToBusiness')}
                            </button>
                          )}
                        </div>
                      )}
                      <AccountingCard key={order.paidBy?.id ?? ''} scope={{ orderId: order.id, kind: 'purchase' }} />
                    </>
                  ),
                } : undefined}
              />
            </div>
          ),
          commission: (
            <CommissionTab
              orderId={order.id}
              commissionPayments={commissionPayments}
              onPaymentLinked={() => { setActivityKey(k => k + 1); void askDoneAfterCommission(); }}
              ownerId={ownerId} onOwner={pickOwner} ownerOptions={ownerOptions}
              commissionPct={commissionPct} onCommissionPct={setCommissionPct}
              isPurchaser={isPurchaser} orderLocked={orderLocked} isArchived={isArchived}
              rateLocked={orderLocked && !paymentReview}
              selfReimbursed={selfReimbursed} reimbursedTo={reimbursedTo}
              commission={earnings.commission}
              reimbursement={earnings.reimbursement}
              effectiveTotalCost={effectiveTotalCost}
              revenue={totals.revenue}
              fees={cost.fees}
              otherFeesNote={otherFeesNote}
              effectiveProfit={effectiveProfit}
              commissionRateApplied={commissionRateApplied}
              lineCount={lines.length}
              pricedCount={totals.pricedCount}
              firstName={order.userName.split(' ')[0]}
              locale={locale}
              commissionShots={commissionShots}
              commissionPaidBy={commissionPaidBy}
              canEditCommissionPayment={!isPurchaser}
              ledger={user?.role === 'manager' && (
                <>
                  {isManager && (
                    <AccountingCard key={commissionPayments.version} recordLabel="cpCreateRmb" recordHint="cpRmbCreateHint" scope={{ orderId: order.id, kind: 'commission' }} onRecorded={onAccountingRecorded} />
                  )}
                </>
              )}
            />
          ),
          notes: (
            <div className="oe-tabpad" style={{ display: 'grid', gap: 14 }}>
              <div className="field" style={{ marginBottom: 0 }}>
                <label className="label" htmlFor="eo-notes">{t('orderNotes')}</label>
                <textarea
                  id="eo-notes"
                  className="input"
                  rows={3}
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder={t('orderNotesPh')}
                  disabled={!notesOpen}
                  style={{ width: '100%', resize: 'vertical', minHeight: 64, fontFamily: 'inherit', lineHeight: 1.5 }}
                />
              </div>
              {(submissionAtts.length > 0 || notesOpen) && (
                <div className="field" style={{ marginBottom: 0 }}>
                  <label className="label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Icon name="paperclip" size={12} /> {t('poSubmissionEvidenceTitle')}
                    <span style={{ fontWeight: 400, color: 'var(--fg-subtle)' }}>· {t('eoFilesNotProof')}</span>
                  </label>
                  <div style={{ display: 'grid', gap: 8 }}>
                    {submissionAtts.map(a => (
                      <AttachmentChip
                        key={a.id}
                        a={a}
                        onRemove={notesOpen ? () => void proof.removeChatAtt(a) : undefined}
                      />
                    ))}
                    {notesOpen && (
                      <AttachmentDropzone
                        boxHint={t('poSubmitAttachHint')}
                        uploading={proof.chatUploading}
                        onFiles={files => void proof.addChatFiles(files)}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
          ),
          actions: <ActionsPanel bare {...recActions.panel} />,
          activity: (
            <OrderActivityLog events={events} className="oe-activity-tab" />
          ),
        }}
      </OrderTabs>

      <OrderFooter
        total={cost.total}
        fees={cost.fees}
        goodsOverridden={goodsOverridden}
        earnName={order.userName.split(' ')[0]}
        commission={earnings.commission}
        reimbursement={selfReimbursed ? earnings.reimbursement : null}
        dirtySections={[
          dirtyBy.products ? t('poReadyProducts') : null,
          dirtyBy.delivery ? t('eoTabDelivery') : null,
          dirtyBy.payment ? t('eoTabPayment') : null,
          dirtyBy.commission ? t('eoTabCommission') : null,
          dirtyBy.notes ? t('eoTabNotes') : null,
        ].filter((x): x is string => !!x)}
        retryablePhotos={retryablePhotos}
        onRetryPhotos={() => void retryQueuedPhotos()}
        retryDisabled={saving || photos.busy}
        onCancel={leave}
        onSave={attemptSave}
        saving={saving}
        hasChanges={dirty}
        // Notes stay open under review and save without pulling the PO back.
        viewOnly={viewOnlyReview}
        saveTitle={saveBlockers[0]}
        locale={locale}
      />
      </div>

      {activeIdx !== null && lines[activeIdx] && (
        <LineDrawer
          // See DesktopSubmit: the drawer's per-line state (notably the
          // category-switch undo, which snapshots the whole line) must not
          // survive a move to another row.
          key={lines[activeIdx]._id ?? lines[activeIdx]._cid}
          line={lines[activeIdx]}
          idx={activeIdx}
          editing
          onChange={patch => updateLine(activeIdx, patch)}
          onClose={() => setActiveIdx(null)}
          onRemove={() => removeLine(activeIdx)}
          canRemove={lines.length > 1 && activeShippedOn.length === 0}
          onConfirmLine={() => confirmLine(activeIdx)}
          onConfirmError={showErrorDialog}
          duplicateOnLines={dupByIdx.get(activeIdx)?.map(j => lineRef(lines[j], t, newNos[j]))}
          newNo={newNos[activeIdx]}
          readOnly={!canEditOrder || activeShippedOn.length > 0}
          readOnlyNote={canEditOrder && activeShippedOn.length > 0
            ? lineHeldTitle(t, activeShippedOn) : undefined}
          sellPriceEditable={paymentReview}
          missingFields={missingNamesFor(lines[activeIdx])}
          missingKeys={lineRule(lines[activeIdx]).missingKeys}
          market={marketFor(lines[activeIdx].partNumber)}
          photoCtx={{
            orderId: order.id,
            // A line added in this session isn't persisted until Confirm line
            // or Save, so it has no id to hang a photo off yet — files picked
            // for it are buffered as local previews and uploaded when it lands.
            lineId: lines[activeIdx]._id ?? null,
            pending: photos.queuedFor(lines[activeIdx]._cid),
            onAddFiles: files => addLinePhotos(activeIdx, files),
            onRemovePending: p => photos.remove(lines[activeIdx]._cid, p),
            onRemoveSaved: photo => void removeLinePhoto(activeIdx, photo),
            busy: photos.busy,
          }}
        />
      )}

      {showDelete && (
        <Modal onClose={() => { if (!deleting) setShowDelete(false); }} shellStyle={{ maxWidth: 460 }}>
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
                <div className="modal-sub">
                  {t('eoDeleteSubFull')}
                </div>
              </div>
            </div>
          </div>
          <div className="modal-body">
            <div className="field">
              <label className="label">
                {t('dangerTypeToConfirmPrefix')} <span className="mono">{order.id}</span> {t('dangerTypeToConfirmSuffix')}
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
                  onCancel();
                } catch (e) {
                  handleFetchError(e);
                  setDeleting(false);
                }
              }}
            >
              {deleting ? '…' : t('deleteOrder')}
            </button>
          </div>
        </Modal>
      )}

      {showArchive && (
        <Modal
          onClose={() => { if (!archiving) { setShowArchive(false); setArchiveConflict(null); } }}
          shellStyle={{ maxWidth: archiveConflict ? 560 : 460 }}
        >
          <div className="modal-head">
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
              <div style={{
                width: 36, height: 36, borderRadius: 8,
                // Cool/violet tone — deliberately distinct from the destructive
                // red of Delete. Archive is reversible; the colour should not
                // alarm.
                background: 'oklch(0.96 0.04 295)', color: 'oklch(0.45 0.16 295)',
                display: 'grid', placeItems: 'center', flexShrink: 0,
              }}>
                <Icon name="box" size={18} />
              </div>
              <div>
                <div className="modal-title">
                  {archiveConflict ? t('archiveConflictTitle') : t('eoArchiveModalTitle', { id: order.id })}
                </div>
                <div className="modal-sub">
                  {archiveConflict ? t('archiveConflictIntro', { id: order.id }) : t('eoArchiveModalBody')}
                </div>
              </div>
            </div>
          </div>
          {archiveConflict && (
              <div className="modal-body" style={{ paddingTop: 0 }}>
                <ArchiveConflictList conflict={archiveConflict} linkSellOrders />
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
              {archiving ? '…' : archiveConflict ? t('archiveConflictConfirm') : t('archiveOrder')}
            </button>
          </div>
        </Modal>
      )}

      {serialIssues && (
        <SerialCheckDialog issues={serialIssues} onClose={() => setSerialIssues(null)} />
      )}

      {reviewPrompt}
      {takeover.dialog}
      {zeroCostAsk && (
        <ZeroCostConfirmDialog
          lines={zeroCostAsk}
          onCancel={() => setZeroCostAsk(null)}
          onConfirm={() => { setZeroCostAsk(null); setZeroCostConfirmed(true); setHandoffOpen(true); }}
        />
      )}
      {mismatch.dialog}
      {partQ.dialog}

      {dupConfirm && (
        <DupPartDialog
          groups={dupConfirm}
          refOf={j => lineRef(lines[j], t, newNos[j])}
          busy={saving}
          confirmTone="primary"
          confirmLabel={t('dupPartSaveAnyway')}
          onClose={() => { setDupConfirm(null); takeBackMove(); }}
          onOpenLine={idx => {
            setDupConfirm(null);
            takeBackMove();
            setActiveIdx(idx);
            focusLineQty(idx);
          }}
          onConfirm={async () => {
            setDupConfirm(null);
            if (!(await askRevert(materialDirty))) return;
            if (!(await doSave())) takeBackMove();
          }}
        />
      )}

      {revertConfirm && (
        <Modal onClose={() => revertConfirm(false)} shellStyle={{ maxWidth: 460 }}>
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
            <button className="btn primary" onClick={() => revertConfirm(true)}>
              {t('revertWarnConfirm')}
            </button>
          </div>
        </Modal>
      )}

      {pendingRevert.length > 0 && (
        <RevertNoticeDialog
          orderId={order.id}
          changes={pendingRevert}
          onAcknowledged={() => { setPendingRevert([]); setActivityKey(k => k + 1); }}
          onDismiss={() => setPendingRevert([])}
        />
      )}

      {lightboxUrl && (
        <ImageLightbox url={lightboxUrl} alt={t('aiPhotoLabel')} onClose={() => setLightboxUrl(null)} />
      )}

      {handoffOpen && user && (
        <HandoffDialog
          init={{
            order,
            lines: { count: lines.length, units: totals.qty, goods: cost.goods, zeroCost: zeroCostLines(lines).length },
            zeroCostConfirmed,
            warehouseId,
            payment,
            paidByUserId,
            paymentMethod,
            paypalTxnId: paypalTxn,
            proof,
            currentUser: { id: user.id, name: user.name },
          }}
          onCancel={() => setHandoffOpen(false)}
          onDone={() => {
            setHandoffOpen(false);
            setSavedStatus('In Transit');
            setStatus('In Transit');
            applyLifecycle('in_transit');
            setActivityKey(k => k + 1);
            // Land on the In Transit panel — the box's journey — rather than
            // back on the list.
            if (onReload) {
              window.__showToast?.(t('hoDone', { id: order.id }), 'success');
              // The order moved; a failed re-read must say so, not leave the
              // In Transit panel drawn over the Draft's props.
              onReload().catch(handleFetchError);
              return;
            }
            onSaved(t('hoDone', { id: order.id }));
          }}
        />
      )}
      {doneDialogOpen && (
        <StatusChangeDialog
          orderId={order.id}
          to="Done"
          currentStatus={effectiveStatus}
          initialNote={doneNote}
          initialAttachments={doneAttachments}
          attachments={commissionShots}
          apiBase="/api/orders"
          variant="purchase"
          notice={<CommissionUnpaidNotice hidden={commissionPayments.hidden} />}
          onCancel={() => setDoneDialogOpen(false)}
          onConfirm={({ note }) => {
            setDoneNote(note);
            setDoneDialogOpen(false);
            moveTo('Done');
          }}
          onMutated={() => setActivityKey(k => k + 1)}
        />
      )}
      <CommissionPaidByConfirm paidBy={commissionPaidBy} />
      {uncountedAsk && (
        <UncountedApproveDialog
          checked={uncountedAsk.checked}
          total={uncountedAsk.total}
          onCancel={() => setUncountedAsk(null)}
          onReview={() => { setUncountedAsk(null); openReview(); }}
          onConfirm={() => { setUncountedAsk(null); moveTo('Ready to Pay'); }}
        />
      )}
      {doneAsk && (
        <CommissionDoneAsk
          orderId={order.id}
          onCancel={() => setDoneAsk(false)}
          onConfirm={() => { setDoneAsk(false); void advanceTo('Done'); }}
        />
      )}
      {recActions.overlay}
    </>
  );
}

// ─── Conversion helpers ──────────────────────────────────────────────────────
function editLineToInsert(l: EditLine, status: string) {
  const sp = l.sellPrice;
  return {
    category:       l.category,
    status,
    sellPrice:      sp == null || sp === '' ? null : Number(sp),
    qty:            Number(l.qty) || 0,
    unitCost:       Number(l.unitCost) || 0,
    brand:          l.brand ?? null,
    capacity:       l.capacity ?? null,
    type:           l.type ?? null,
    generation:     l.generation ?? null,
    classification: l.classification ?? null,
    rank:           l.rank ?? null,
    speed:          l.speed ?? null,
    interface:      l.interface ?? null,
    formFactor:     l.formFactor ?? null,
    description:    l.description ?? null,
    itemType:      l.itemType ?? null,
    partNumber:     l.partNumber ?? null,
    serialNumber:   l.serialNumber ?? null,
    chipNumber:     l.chipNumber ?? null,
    condition:      l.condition,
    health:         l.health ?? null,
    rpm:            l.rpm ?? null,
    scanImageId:    l.scanImageId ?? null,
    scanConfidence: l.scanConfidence ?? null,
  };
}
