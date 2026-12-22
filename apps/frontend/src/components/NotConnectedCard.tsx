import type { ReactNode } from 'react';
import { Icon } from './Icon';
import { RouteLink } from './RouteLink';
import '../styles/facebookPool.css';

// What a monitor page shows when the service behind it isn't reachable: what
// the monitor does, who can connect it, and where to go next. It never names
// an env var: the reader is a manager, not whoever runs the server.

export type NotConnectedAction = { to: string; label: string };

export function NotConnectedCard({ title, what, who, actions = [], children }: {
  title: string; what: string; who: string; actions?: readonly NotConnectedAction[]; children?: ReactNode;
}) {
  return (
    <section className="card nc-card" aria-label={title}>
      <div className="card-body nc-body">
        <Icon name="info" size={16} style={{ flexShrink: 0, marginTop: 2 }} />
        <div className="nc-text">
          <h2 className="nc-title">{title}</h2>
          <p>{what}</p>
          <p className="nc-who">{who}</p>
          {actions.length > 0 && (
            <div className="nc-actions">
              {actions.map((a, i) => (
                <RouteLink key={a.to} to={a.to} className={`btn sm${i === 0 ? ' primary' : ''}`}>{a.label}</RouteLink>
              ))}
            </div>
          )}
          {children}
        </div>
      </div>
    </section>
  );
}
