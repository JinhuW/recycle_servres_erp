import type { CSSProperties } from 'react';
import '../styles/facebookPool.css';

// The one filter-chip row for Leads and Monitors: a pill per bucket with a
// dot and its count, the pressed one the filter. Pressing the pressed chip
// again goes back to the first one, which is the "all" bucket by convention.

export type FilterChip<K extends string> = {
  key: K;
  label: string;
  count?: number;
  /** A colour for the dot, such as `var(--pos)`; muted when left out. */
  tone?: string;
  hint?: string;
  /** Extra classes on the button, for rows that colour dots by class. */
  className?: string;
};

export function FilterChips<K extends string>({ chips, value, onChange, label, className }: {
  chips: readonly FilterChip<K>[]; value: K; onChange: (k: K) => void; label?: string; className?: string;
}) {
  const first = chips[0]?.key;
  return (
    <div className={`fp-legend${className ? ` ${className}` : ''}`} role="group" aria-label={label}>
      {chips.map(c => (
        <button key={c.key} type="button" className={`fp-legend-item${c.className ? ` ${c.className}` : ''}`}
          aria-pressed={value === c.key} title={c.hint}
          style={c.tone ? ({ '--fp-color': c.tone } as CSSProperties) : undefined}
          onClick={() => onChange(value === c.key && first !== undefined ? first : c.key)}>
          <i className="fp-dot" />
          <span>{c.label}</span>
          {c.count !== undefined && <b>{c.count}</b>}
        </button>
      ))}
    </div>
  );
}
