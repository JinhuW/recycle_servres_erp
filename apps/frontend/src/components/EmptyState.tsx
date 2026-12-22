import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

// What a list says when it has nothing to show. One look for every page, in
// place of the per-page `.xx-empty` classes; say why it is empty and offer the
// one action that fills it.
export function EmptyState({ icon, title, body, action, compact = false }: {
  icon?: IconName;
  title: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={'empty-state' + (compact ? ' compact' : '')} role="status">
      {icon && <Icon name={icon} size={24} className="empty-state-icon" />}
      <div className="empty-state-title">{title}</div>
      {body && <div className="empty-state-body">{body}</div>}
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}
