import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Icon } from './Icon';
import { useT } from '../lib/i18n';
import { useEscapeKey } from '../lib/useEscapeKey';
import { useFocusTrap } from '../lib/useFocusTrap';

export type ErrorDialogContent = {
  msg: string;
  // Per-problem lines. A blocked save lists every field it is waiting on so
  // the fix is one pass, not one dialog per attempt.
  details?: string[];
  title?: string;
  // A way to try again from the dialog, for a failure the user can't fix by
  // changing anything, such as a lost connection.
  action?: { label: string; run: () => void };
};

type QueuedError = ErrorDialogContent & { seq: number };

// A failed call's reference line ends in its request id
// (`<method path> · <status> · <id>`, lib/errorToast.ts). Every retry mints a
// new id, so comparing it would make each repeat of one failure a new dialog.
const withoutRequestId = (detail: string) => detail.replace(/( · \d{3}) · \S+$/, '$1');

const detailsKey = (c: ErrorDialogContent) =>
  (c.details ?? []).map(withoutRequestId).join('\n');

// One with a retry is never folded into another: each retries its own call.
const sameProblem = (a: ErrorDialogContent, b: ErrorDialogContent) =>
  !a.action && !b.action && a.msg === b.msg && a.title === b.title && detailsKey(a) === detailsKey(b);

/**
 * Errors queue instead of overwriting one another: a photo upload and an
 * evidence upload can fail in the same submit, and the second problem used to
 * replace the first before it had been read.
 *
 * Both shells share it so they cannot answer the same failure differently.
 */
export function useErrorDialogQueue() {
  const [queue, setQueue] = useState<QueuedError[]>([]);
  const seq = useRef(0);
  // A repeat of a problem still waiting to be read is the same problem, so it
  // doesn't earn a second OK click.
  const push = useCallback((next: ErrorDialogContent) => {
    setQueue(prev => (prev.some(d => sameProblem(d, next))
      ? prev
      : [...prev, { ...next, seq: ++seq.current }]));
  }, []);
  const dismiss = useCallback(() => setQueue(ds => ds.slice(1)), []);
  return { current: queue[0] ?? null, push, dismiss };
}

// The single surface for errors: a blocking dialog, not a corner toast that
// scrolls a validation message past the user in 2.6s. Both shells render one
// of these and register it on window (see lib/errorToast.ts).
export function ErrorDialog({ content, onClose }: {
  content: ErrorDialogContent;
  onClose: () => void;
}) {
  const { t } = useT();
  useEscapeKey(onClose);
  const shellRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const bodyId = useId();

  // The caret goes back where it came from. The dialog interrupts an action —
  // a Save, a photo pick — and leaves the user at the control that raised it.
  // Read during the first render, not in the effect: by the time effects run,
  // `autoFocus` has already moved focus onto the OK button.
  const [opener] = useState(() => document.activeElement);
  useEffect(() => () => { if (opener instanceof HTMLElement) opener.focus(); }, [opener]);

  // Tab must not reach the drawer behind an opaque backdrop: the fields are
  // invisible, so a keyboard user would be typing into a form they can't see.
  // The shared trap, not one of its own: the Modal or sheet that raised the
  // error is on the same stack, and only the top entry answers Tab.
  useFocusTrap(shellRef);

  return (
    // Above every other modal (drawers sit at 80, dialogs at 100–120): an error
    // is always a reply to whatever is already open.
    <div className="modal-backdrop" style={{ zIndex: 200 }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        ref={shellRef}
        className="modal-shell"
        style={{ maxWidth: 460 }}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        onClick={e => e.stopPropagation()}
      >
        <div className="modal-head">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <div style={{
              width: 36, height: 36, borderRadius: 8,
              background: 'var(--warn-soft)', color: 'var(--warn-strong)',
              display: 'grid', placeItems: 'center', flexShrink: 0,
            }}>
              <Icon name="alert" size={18} />
            </div>
            <div>
              <div className="modal-title" id={titleId}>{content.title ?? t('errDialogTitle')}</div>
              <div className="modal-sub" id={bodyId}>{content.msg}</div>
            </div>
          </div>
        </div>
        {content.details && content.details.length > 0 && (
          <div className="modal-body">
            <ul style={{ margin: 0, padding: '0 0 0 18px', display: 'grid', gap: 6, fontSize: 13 }}>
              {content.details.map((d, i) => <li key={i}>{d}</li>)}
            </ul>
          </div>
        )}
        <div className="modal-foot">
          {content.action ? (
            <>
              <button className="btn" onClick={onClose}>{t('errDialogLater')}</button>
              <button className="btn accent" autoFocus onClick={() => { onClose(); content.action!.run(); }}>
                {content.action.label}
              </button>
            </>
          ) : (
            <button className="btn accent" autoFocus onClick={onClose}>{t('errDialogOk')}</button>
          )}
        </div>
      </div>
    </div>
  );
}
