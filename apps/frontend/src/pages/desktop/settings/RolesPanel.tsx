import { useEffect, useState } from 'react';
import { GRANTABLE_ACCESS, type AccessEvent, type AccessGateMode, type AccessKey } from '@recycle-erp/shared';
import { Icon } from '../../../components/Icon';
import { Modal } from '../../../components/Modal';
import { TableSkeleton } from '../../../components/Skeleton';
import { api } from '../../../lib/api';
import { showSuccessToast } from '../../../lib/errorToast';
import { useT } from '../../../lib/i18n';
import { roleName, type RoleSummary, type RolesAnswer } from '../../../lib/roles';
import { AccessGrid } from './AccessGrid';
import { readFailed, refusalText, roleNameCopy, roleSaveLines } from './accessText';
import { AccessConfirm, ConfirmDialog } from './dialogs';
import { AccessHistory } from './MemberAccessTab';
import { SettingsHeader } from './_shared';

/** Says whether the gate refuses yet, with the switch that changes it. */
export function ModeBanner({ mode, onTurnOn, onTurnOff }: {
  mode: AccessGateMode; onTurnOn: () => void; onTurnOff: () => void;
}) {
  const { t } = useT();
  const log = mode === 'log';
  return (
    <div className={'access-mode ' + (log ? 'is-log' : 'is-on')}>
      <Icon name={log ? 'info' : 'shield'} size={16} />
      <div className="access-mode-text">
        <div className="access-mode-title">{t(log ? 'rolesModeLogTitle' : 'rolesModeOnTitle')}</div>
        <div className="access-mode-sub">{t(log ? 'rolesModeLogBody' : 'rolesModeOnBody')}</div>
      </div>
      {log
        ? <button type="button" className="btn primary" onClick={onTurnOn}>{t('rolesTurnOn')}</button>
        : <button type="button" className="btn" onClick={onTurnOff}>{t('rolesTurnOff')}</button>}
    </div>
  );
}

/** What picking role `to` in the list does while `from` is open. */
export function nextPick(from: string, to: string, dirty: boolean): { stay: true } | { go: string } | { ask: string } {
  if (to === from) return { stay: true };
  return dirty ? { ask: to } : { go: to };
}

export function DiscardRoleEdits({ role, onKeep, onDiscard }: { role: string; onKeep: () => void; onDiscard: () => void }) {
  const { t } = useT();
  return (
    <ConfirmDialog
      title={t('rolesDiscardTitle', { role })}
      message={t('rolesDiscardBody')}
      confirmLabel={t('rolesDiscard')}
      cancelLabel={t('rolesKeepEditing')}
      danger
      onCancel={onKeep}
      onConfirm={onDiscard}
    />
  );
}

type Asking =
  | { kind: 'save' }
  | { kind: 'delete' }
  | { kind: 'mode'; to: AccessGateMode }
  | { kind: 'create' };

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(k => b.includes(k));

export function RolesPanel() {
  const { t, locale } = useT();
  const [data, setData] = useState<RolesAnswer | null>(null);
  const [picked, setPicked] = useState<string>('manager');
  const [draft, setDraft] = useState<{ name: string; access: AccessKey[] } | null>(null);
  const [history, setHistory] = useState<AccessEvent[] | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [leavingFor, setLeavingFor] = useState<string | null>(null);

  const load = () => api.get<RolesAnswer>('/api/roles').then(setData).catch(readFailed);
  useEffect(() => { void load(); }, []);

  const role = data?.roles.find(r => r.id === picked) ?? data?.roles[0] ?? null;
  // The draft follows the role picked, and what the server says it is now.
  useEffect(() => {
    setDraft(role ? { name: role.name, access: role.access } : null);
  }, [role?.id, role?.name, role?.access.join()]);
  useEffect(() => {
    if (!role) return;
    let alive = true;
    setHistory(null);
    api.get<{ items: AccessEvent[] }>(`/api/roles/${role.id}/history`)
      .then(r => { if (alive) setHistory(r.items); }, readFailed);
    return () => { alive = false; };
  }, [role?.id, data]);

  const log = data?.mode === 'log';
  const shownName = (r: RoleSummary) => roleName(t, r);
  const naming = role && draft ? roleNameCopy(t, role, draft.name) : null;
  const dirty = !!naming && !!role && !!draft && (naming.dirty || !sameSet(draft.access, role.access));
  const pick = (id: string) => {
    if (!role) return;
    const next = nextPick(role.id, id, dirty);
    if ('go' in next) setPicked(next.go);
    else if ('ask' in next) setLeavingFor(next.ask);
  };

  const ask = (a: Asking) => { setRefusal(null); setAsking(a); };
  const close = () => { if (!busy) { setAsking(null); setRefusal(null); } };

  // A refusal stays in its dialog; the screen shows what holds now.
  const run = async (write: () => Promise<void>, done: string) => {
    setBusy(true);
    try {
      await write();
      setAsking(null);
      showSuccessToast(done);
    } catch (e) {
      setRefusal(refusalText(t, e, { roleName: role ? shownName(role) : undefined }));
    } finally {
      setBusy(false);
      void load();
    }
  };

  const save = () => run(async () => {
    if (!role || !draft) return;
    const body: { name?: string; access?: AccessKey[] } = {};
    if (roleNameCopy(t, role, draft.name).dirty) body.name = draft.name.trim();
    if (!sameSet(draft.access, role.access)) body.access = draft.access;
    await api.patch(`/api/roles/${role.id}`, body);
  }, t('rolesSaved'));

  const remove = () => run(async () => {
    if (!role) return;
    await api.delete(`/api/roles/${role.id}`);
    setPicked('manager');
  }, t('rolesDeleted'));

  const setMode = (to: AccessGateMode) => run(async () => {
    await api.put('/api/roles/mode', { mode: to });
  }, t(to === 'enforce' ? 'rolesModeOnToast' : 'rolesModeOffToast'));

  const create = () => run(async () => {
    const r = await api.post<{ id: string }>('/api/roles', { name: newName.trim() });
    setPicked(r.id);
    setNewName('');
  }, t('rolesCreated'));

  return (
    <>
      <SettingsHeader
        title={t('rolesTitle')}
        sub={t('rolesSub')}
        actions={
          <button
            type="button"
            className="btn"
            disabled={!data || log}
            title={log ? t('rolesNewLocked') : undefined}
            onClick={() => ask({ kind: 'create' })}
          >
            <Icon name="plus" size={14} /> {t('rolesNew')}
          </button>
        }
      />

      {data && (
        <ModeBanner
          mode={data.mode}
          onTurnOn={() => ask({ kind: 'mode', to: 'enforce' })}
          onTurnOff={() => ask({ kind: 'mode', to: 'log' })}
        />
      )}

      {!data || !role || !draft ? (
        <div className="card"><TableSkeleton rows={6} cols={2} /></div>
      ) : (
        <div className="roles-layout">
          <nav className="card roles-list" aria-label={t('rolesTitle')}>
            {data.roles.map(r => (
              <button
                key={r.id}
                type="button"
                className={'roles-list-item ' + (r.id === role.id ? 'active' : '')}
                onClick={() => pick(r.id)}
              >
                <span className="roles-list-name">{shownName(r)}</span>
                <span className="roles-list-count num">{r.members.length}</span>
              </button>
            ))}
          </nav>

          <div className="roles-main">
            <div className="card">
              <div className="card-head">
                <div className="roles-head">
                  <input
                    className="input roles-name"
                    aria-label={t('rolesNameLabel')}
                    value={draft.name}
                    onChange={e => setDraft({ ...draft, name: e.target.value })}
                    maxLength={40}
                  />
                  {role.builtIn && <span className="chip muted">{t('rolesBuiltIn')}</span>}
                  <span className="card-sub">
                    {t('rolesMembers', { n: role.members.length })}
                    {role.members.length > 0 && ` · ${role.members.map(m => m.name).join(', ')}`}
                  </span>
                </div>
              </div>
              <div className="card-body">
                <div className="roles-tabs-head">
                  <div className="card-title">{t('rolesTabs')}</div>
                  <div className="card-sub">{t('rolesTabsSub')}</div>
                </div>
                {role.locked ? (
                  <>
                    <div className="help roles-note">{t('rolesManagerAll')} {t('rolesManagerOnly')}</div>
                    <AccessGrid held={GRANTABLE_ACCESS} readOnly worksAll />
                  </>
                ) : (
                  <>
                    {log && <div className="help roles-note">{t('rolesLockedLog')}</div>}
                    <AccessGrid
                      held={draft.access}
                      readOnly={log}
                      onChange={access => setDraft({ ...draft, access })}
                    />
                  </>
                )}
              </div>
              <div className="modal-foot roles-foot">
                {role.builtIn
                  ? <span className="help">{t('rolesBuiltInNoDelete')}</span>
                  : (
                    <button type="button" className="btn danger-ink" onClick={() => ask({ kind: 'delete' })}>
                      <Icon name="trash" size={13} /> {t('rolesDelete')}
                    </button>
                  )}
                <button
                  type="button"
                  className="btn primary"
                  disabled={!dirty || !draft.name.trim()}
                  onClick={() => ask({ kind: 'save' })}
                >
                  {t('save')}
                </button>
              </div>
            </div>

            <div className="card">
              <div className="card-head"><div className="card-title">{t('rolesHistory')}</div></div>
              <div className="card-body">
                {history === null ? <TableSkeleton rows={3} cols={2} /> : <AccessHistory items={history} />}
              </div>
            </div>
          </div>
        </div>
      )}

      {asking?.kind === 'save' && role && draft && (
        <AccessConfirm
          title={naming!.title}
          confirmLabel={t('save')}
          busy={busy}
          error={refusal}
          onCancel={close}
          onConfirm={save}
        >
          {roleSaveLines(t, locale, {
            members: role.members.map(m => m.name),
            before: role.access, after: draft.access,
            nameBefore: naming!.nameBefore, nameAfter: naming!.nameAfter,
          }).map(line => <p key={line} className="access-confirm-line">{line}</p>)}
        </AccessConfirm>
      )}

      {leavingFor && role && (
        <DiscardRoleEdits
          role={shownName(role)}
          onKeep={() => setLeavingFor(null)}
          onDiscard={() => { setPicked(leavingFor); setLeavingFor(null); }}
        />
      )}

      {asking?.kind === 'delete' && role && (
        <AccessConfirm
          title={t('rolesDeleteTitle', { role: shownName(role) })}
          confirmLabel={t('rolesDelete')}
          danger
          busy={busy}
          error={refusal}
          onCancel={close}
          onConfirm={remove}
        >
          <p className="access-confirm-line">{t('rolesDeleteBody')}</p>
        </AccessConfirm>
      )}

      {asking?.kind === 'mode' && (
        <AccessConfirm
          title={t(asking.to === 'enforce' ? 'rolesTurnOnConfirmTitle' : 'rolesTurnOffConfirmTitle')}
          confirmLabel={t(asking.to === 'enforce' ? 'rolesTurnOn' : 'rolesTurnOff')}
          busy={busy}
          error={refusal}
          onCancel={close}
          onConfirm={() => setMode(asking.to)}
        >
          <p className="access-confirm-line">
            {t(asking.to === 'enforce' ? 'rolesTurnOnConfirmBody' : 'rolesTurnOffConfirmBody')}
          </p>
        </AccessConfirm>
      )}

      {asking?.kind === 'create' && (
        <Modal onClose={close} shellClassName="access-confirm">
          <form onSubmit={e => { e.preventDefault(); if (newName.trim() && !busy && !refusal) void create(); }}>
            <div className="modal-head">
              <div>
                <div className="modal-title">{t('rolesNew')}</div>
                <div className="modal-sub">{t('rolesNewSub')}</div>
              </div>
            </div>
            <div className="modal-body access-confirm-body">
              <div className="field">
                <label className="label" htmlFor="new-role-name">{t('rolesNameLabel')}</label>
                <input
                  id="new-role-name"
                  className="input"
                  value={newName}
                  maxLength={40}
                  autoFocus
                  onChange={e => { setNewName(e.target.value); setRefusal(null); }}
                />
              </div>
              {refusal && <div className="access-refusal" role="alert">{refusal}</div>}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" onClick={close} disabled={busy}>{t('cancel')}</button>
              <button type="submit" className="btn primary" disabled={busy || !newName.trim() || !!refusal}>
                {busy ? '…' : t('rolesCreate')}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
