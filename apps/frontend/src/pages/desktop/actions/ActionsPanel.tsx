import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { AccessKey, ActionItem, ActionLink, ActionLinkType, ActionStatus } from '@recycle-erp/shared';
import { Icon } from '../../../components/Icon';
import { actionsApi, actionsChanged, STATUS_KEY } from '../../../lib/actions';
import { useCan, useMayWork } from '../../../lib/access';
import { handleFetchError } from '../../../lib/errorToast';
import { useT } from '../../../lib/i18n';
import { actionPath, navigate } from '../../../lib/route';
import { ActionDialog } from './ActionDialog';
import { ActionDrawer } from './ActionDrawer';
import { Avatar, DueChip, actionToday } from './shared';
import '../../../styles/actions.css';

type Options = {
  /** The record's number, or for a client its name: what a new card links to. */
  label: string;
  /** Inside a dialog (the client drawer): a card opens on the board instead. */
  openInBoard?: boolean;
};

// What someone changes a record under. A card is linked only to a record its
// writer may work on; the cards already there open for anyone.
const RECORD_ACCESS: Record<ActionLinkType, AccessKey> = {
  client: 'clients.view', po: 'orders.view', so: 'sellorders.view', as: 'aftersales.view', lot: 'inventory.view', ws: 'leads_website.view',
};

/**
 * One record's cards: the panel's props and the overlay (create dialog, card
 * drawer) the host renders. The overlay is separate so a host that is itself
 * a dialog can place it beside its <Modal> rather than inside.
 */
export function useRecordActions(type: ActionLinkType, id: string, { label, openInBoard = false }: Options) {
  // The hosts are other tabs' records, which someone without Actions opens too.
  const can = useCan();
  const enabled = can('actions.view');
  // Without the tab itself the record is the reader's own (a purchaser's lot),
  // which the tab's view-only rule does not reach.
  const mayWork = useMayWork(RECORD_ACCESS[type]);
  const mayAdd = mayWork || !can(RECORD_ACCESS[type]);
  const [items, setItems] = useState<ActionItem[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ActionItem | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!enabled) return;
    actionsApi.byRecord(type, id).then(r => setItems(r.items), handleFetchError);
  }, [type, id, enabled]);
  useEffect(() => { load(); }, [load]);

  const link: ActionLink = type === 'client'
    ? { type, id, label: 'Client', name: label, canOpen: true, deleted: false }
    : { type, id, label, canOpen: true, deleted: false };
  const open = (item: ActionItem) => (openInBoard ? navigate(actionPath(item.id)) : setOpenId(item.id));

  const overlay: ReactNode = enabled && (
    <>
      {openId && (
        <ActionDrawer
          key={openId}
          id={openId}
          initial={items?.find(i => i.id === openId)}
          onClose={() => setOpenId(null)}
          onChanged={load}
          onRemoved={() => { setOpenId(null); load(); }}
          onEdit={setEditing}
          onMove={async (item, to: ActionStatus) => {
            try {
              await actionsApi.move(item.id, to, null);
              actionsChanged();
              load();
            } catch (err) { handleFetchError(err); }
          }}
        />
      )}
      {(creating || editing) && (
        <ActionDialog
          item={editing ?? undefined}
          link={link}
          zIndex={110}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSaved={() => { setCreating(false); setEditing(null); load(); }}
        />
      )}
    </>
  );

  return {
    /** False without Actions: the host leaves the panel, and any heading of it, out. */
    enabled,
    open: (items ?? []).filter(i => i.status !== 'done').length,
    panel: { enabled, items, onNew: mayAdd ? () => setCreating(true) : undefined, onOpen: open },
    overlay,
  };
}

type PanelProps = {
  enabled: boolean;
  items: ActionItem[] | null;
  /** Absent when the reader can't link a card to this record. */
  onNew?: () => void;
  onOpen: (item: ActionItem) => void;
  /** Inside a tab or section that has its own frame and heading. */
  bare?: boolean;
  className?: string;
};

/** The cards about one record, open first, with a button to add one. */
export function ActionsPanel({ enabled, items, onNew, onOpen, bare = false, className }: PanelProps) {
  const { t } = useT();
  if (!enabled) return null;
  const today = actionToday();
  const open = (items ?? []).filter(i => i.status !== 'done').length;
  return (
    <div className={`${bare ? '' : 'card '}act-panel${className ? ' ' + className : ''}`}>
      <div className="act-panel-head">
        {!bare && <h3><Icon name="check2" size={14} /> {t('actPanelTitle')}</h3>}
        {items && items.length > 0 && <span className="act-count">{t('actPanelOpen', { n: open })}</span>}
        {onNew && <button className="btn sm" onClick={onNew}><Icon name="plus" size={13} />{t('actNew')}</button>}
      </div>
      {items === null ? <p className="act-muted act-small">{t('actLoading')}</p>
        : items.length === 0 ? <p className="act-muted act-small">{t('actPanelEmpty')}</p>
          : (
            <ul className="act-panel-list">
              {items.map(i => (
                <li key={i.id}>
                  <button className={`act-panel-row${i.status === 'done' ? ' act-panel-done' : ''}`} onClick={() => onOpen(i)}>
                    <span className={`chip act-st-${i.status}`}>{t(STATUS_KEY[i.status])}</span>
                    <span className="act-panel-title">{i.title}</span>
                    <DueChip item={i} today={today} />
                    {i.assignee ? <Avatar name={i.assignee.name} /> : <span className="act-muted act-small">{t('actUnassigned')}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
    </div>
  );
}
