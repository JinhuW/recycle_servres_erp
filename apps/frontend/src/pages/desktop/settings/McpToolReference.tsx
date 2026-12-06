import { useEffect, useState } from 'react';
import { api } from '../../../lib/api';
import { SCOPE_LABEL_KEYS } from '../../../lib/connectorScopes';
import { useT } from '../../../lib/i18n';

// The MCP tools a connector authorised by this user could call, grouped by
// scope. The server builds the list from the registry /api/mcp enforces,
// filtered by the role ceiling consent applies, so a purchaser is never shown
// a tool their connector can't get, and a new tool needs no change here.
export type ToolParam = { name: string; type: string; required: boolean; description: string; values?: string[] };
export type ToolDoc = { name: string; title: string; readOnly: boolean; description: string; params: ToolParam[] };
export type ScopeDoc = { scope: string; tools: ToolDoc[] };

export function McpToolReference() {
  const [scopes, setScopes] = useState<ScopeDoc[] | null>(null);
  useEffect(() => {
    let live = true;
    // A reference, not a control: if it can't load, the page around it still works.
    api.get<{ scopes: ScopeDoc[] }>('/api/me/mcp-tools')
      .then(r => { if (live) setScopes(r.scopes); })
      .catch(() => { if (live) setScopes([]); });
    return () => { live = false; };
  }, []);
  return scopes ? <McpToolReferenceView scopes={scopes} /> : null;
}

const smallCaps: React.CSSProperties = {
  fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--fg-subtle)',
};

export function McpToolReferenceView({ scopes }: { scopes: ScopeDoc[] }) {
  const { t } = useT();
  if (scopes.length === 0) return null;
  const toolCount = scopes.reduce((n, s) => n + s.tools.length, 0);
  return (
    <div className="card" style={{ marginTop: 'var(--gap)' }}>
      <div className="card-head">
        <div>
          <div className="card-title">{t('connectorsToolsTitle')}</div>
          <div className="card-sub">{t('connectorsToolsSub', { n: toolCount })}</div>
        </div>
      </div>
      <div className="card-body" style={{ display: 'grid', gap: 10 }}>
        {scopes.map(s => {
          const key = SCOPE_LABEL_KEYS[s.scope];
          return (
            <details key={s.scope} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px' }}>
              <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
                {key ? t(key) : s.scope}
                <span style={{ fontWeight: 400, color: 'var(--fg-subtle)', marginLeft: 8 }}>
                  {t('connectorsToolsCount', { n: s.tools.length })}
                </span>
              </summary>
              {key && (
                <div style={{ fontSize: 12, color: 'var(--fg-muted)', margin: '6px 0 4px' }}>{t(`${key}Detail`)}</div>
              )}
              <div style={{ display: 'grid', gap: 12, marginTop: 8 }}>
                {s.tools.map(tool => <ToolEntry key={tool.name} tool={tool} />)}
              </div>
            </details>
          );
        })}
        <div className="so-tip"><span>{t('connectorsToolsNote')}</span></div>
      </div>
    </div>
  );
}

function ToolEntry({ tool }: { tool: ToolDoc }) {
  const { t } = useT();
  return (
    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <code className="mono" style={{ fontSize: 13, fontWeight: 600 }}>{tool.name}</code>
        <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{tool.title}</span>
        <span className={tool.readOnly ? 'chip' : 'chip warn'}>
          {t(tool.readOnly ? 'connectorsToolRead' : 'connectorsToolWrite')}
        </span>
      </div>
      {/* Verbatim and in English on purpose: it is the exact text the agent reads. */}
      <div lang="en" style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--fg-muted)', marginTop: 6 }}>
        {tool.description}
      </div>
      {tool.params.length > 0 && (
        <table style={{ width: '100%', marginTop: 8, fontSize: 12, borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left' }}>
              <th style={smallCaps}>{t('connectorsToolParam')}</th>
              <th style={smallCaps}>{t('connectorsToolType')}</th>
              <th style={smallCaps}>{t('connectorsToolDescription')}</th>
            </tr>
          </thead>
          <tbody>
            {tool.params.map(p => (
              <tr key={p.name} style={{ verticalAlign: 'top' }}>
                <td style={{ padding: '3px 8px 3px 0', whiteSpace: 'nowrap' }}>
                  <code className="mono">{p.name}</code>
                  {p.required && <span style={{ color: 'var(--warn)', marginLeft: 4 }}>{t('connectorsToolRequired')}</span>}
                </td>
                <td style={{ padding: '3px 8px 3px 0', whiteSpace: 'nowrap' }} className="mono">{p.type}</td>
                <td lang="en" style={{ padding: '3px 0', color: 'var(--fg-muted)' }}>
                  {p.description}
                  {p.values && <span className="mono"> ({p.values.join(' | ')})</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
