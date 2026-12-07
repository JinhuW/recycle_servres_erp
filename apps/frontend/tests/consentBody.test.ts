import { describe, it, expect } from 'vitest';
import { OPT_IN_SCOPES, consentBody } from '../src/lib/connectorScopes';

describe('consentBody: the consent POST', () => {
  it('names no opt-in scope unless its box is ticked', () => {
    expect(consentBody('r1', ['market:read', 'sellorder:read'])).toEqual({
      req: 'r1', scopes: ['market:read', 'sellorder:read'],
    });
  });

  it('sends a ticked opt-in scope in optIn as well', () => {
    expect(OPT_IN_SCOPES).toContain('erp:sql');
    expect(consentBody('r1', ['market:read', 'erp:sql'])).toEqual({
      req: 'r1', scopes: ['market:read', 'erp:sql'], optIn: ['erp:sql'],
    });
  });
});
