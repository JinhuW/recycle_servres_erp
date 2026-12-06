import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// Rendered without a DOM or language provider, so `t` returns its key.
vi.mock('../../../lib/api', () => ({ api: { get: vi.fn(() => new Promise(() => undefined)) } }));

const { McpToolReferenceView } = await import('./McpToolReference');

describe('the MCP tool reference', () => {
  it('groups tools under their scope, with parameters and a read/write badge', () => {
    const html = renderToString(<McpToolReferenceView scopes={[
      { scope: 'finance:read', tools: [{
        name: 'get_dashboard', title: 'Business dashboard', readOnly: true, description: 'Read-only. The dashboard.',
        params: [{ name: 'range', type: 'string', required: false, description: 'preset window', values: ['7d', '30d'] }],
      }] },
      { scope: 'market:write', tools: [{
        name: 'set_market_price', title: 'Set market price', readOnly: false, description: 'Sets a price.',
        params: [{ name: 'partNumber', type: 'string', required: true, description: 'the part' }],
      }] },
    ]} />);
    expect(html).toContain('connectorsScopeFinanceRead');
    expect(html).toContain('get_dashboard');
    expect(html).toContain('7d | 30d');
    expect(html).toContain('connectorsToolRead');
    expect(html).toContain('connectorsToolWrite');
    expect(html).toContain('connectorsToolRequired');
  });

  it('renders nothing for a role with no tools', () => {
    expect(renderToString(<McpToolReferenceView scopes={[]} />)).toBe('');
  });
});
