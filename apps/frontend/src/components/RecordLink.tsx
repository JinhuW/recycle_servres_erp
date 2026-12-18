import type { ReactNode } from 'react';
import { RouteLink } from './RouteLink';
import { useHeld } from '../lib/access';
import { mayFollow } from '../lib/desktopNav';

/**
 * Another tab's record named in text: a link for whoever can open it, its name
 * for the rest. `opens` is for a caller that knows better than the path, such
 * as a purchaser's own lot naming their own purchase order.
 */
export function RecordLink({ to, className = 'rec-link', title, opens, children }: {
  to: string;
  className?: string;
  title?: string;
  opens?: boolean;
  children: ReactNode;
}) {
  const held = useHeld();
  if (opens ?? mayFollow(held, to)) return <RouteLink to={to} className={className} title={title}>{children}</RouteLink>;
  const plain = className.split(' ').filter(c => c !== 'rec-link').join(' ');
  return <span className={plain || undefined} title={title}>{children}</span>;
}

// A translated sentence with the record id linked. `template` is the raw
// i18n string, still holding its `{id}` placeholder (call t() without vars),
// so both languages keep one key and the parity test keeps its placeholder
// check.
export function linkedSentence(template: string, id: string, to: string, className = 'mono rec-link', opens?: boolean) {
  const [before, after] = template.split('{id}');
  return (
    <>
      {before}
      <RecordLink to={to} className={className} opens={opens}>{id}</RecordLink>
      {after}
    </>
  );
}
