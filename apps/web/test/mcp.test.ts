import { describe, expect, it } from 'vitest';
import { draftBody, headerLine, mcpErrorText, mcpStatusText } from '../lib/mcp';
import { pt } from './tr';

// 35-mcp-servers criteria 2, 8, 9, 10: the texts and the request body of Bots › MCPs.

describe('MCP texts', () => {
  it('shows each status code as a sentence (8)', () => {
    expect(mcpStatusText(pt, 'ok')).toBeNull();
    expect(mcpStatusText(pt, null)).toBe('Ferramentas ainda não descobertas.');
    expect(mcpStatusText(pt, 'never')).toContain('descubra de novo');
    expect(mcpStatusText(pt, 'mcp_http_502')).toBe('O servidor MCP respondeu 502.');
    for (const c of [
      'mcp_unauthorized',
      'mcp_timeout',
      'mcp_unreachable',
      'mcp_redirect',
      'mcp_version',
      'mcp_bad_response',
      'mcp_too_large',
      'mcp_key_unreadable',
    ]) {
      expect(mcpStatusText(pt, c)).not.toBe('Não foi possível descobrir as ferramentas.');
    }
  });

  it('has a sentence for every api error code (9)', () => {
    for (const c of [
      'invalid_mcp',
      'invalid_url',
      'blocked_url',
      'mcp_limit',
      'name_taken',
      'discover_rate_limited',
      'invalid_hidden',
      'invalid_mcp_tools',
    ]) {
      expect(mcpErrorText(pt, c)).not.toBe(mcpErrorText(pt, undefined));
    }
  });

  it('shows a header by name and the end of its value (2)', () => {
    expect(headerLine({ name: 'Authorization', hint: 'wxyz' })).toBe('Authorization ••••wxyz');
  });
});

describe('draftBody', () => {
  it('sends a stored header left blank without a value, so it is kept (10)', () => {
    const body = draftBody(
      {
        name: ' Estoque ',
        url: 'https://mcp.loja.com/mcp ',
        headers: [
          { name: 'Authorization', value: '', hint: 'wxyz' },
          { name: 'X-New', value: 'v1' },
          { name: ' ', value: 'ignored' },
        ],
      },
      false,
    );
    expect(body).toEqual({
      name: 'Estoque',
      url: 'https://mcp.loja.com/mcp',
      headers: [{ name: 'Authorization' }, { name: 'X-New', value: 'v1' }],
    });
  });

  it('sends the daily limit of a global server only when typed (24a)', () => {
    const d = { name: 'G', url: 'https://g.com/mcp', headers: [] };
    expect(draftBody({ ...d, dailyPerWorkspace: '' }, true).dailyPerWorkspace).toBeUndefined();
    expect(draftBody({ ...d, dailyPerWorkspace: '50' }, true).dailyPerWorkspace).toBe(50);
    expect(draftBody({ ...d, dailyPerWorkspace: '5.5' }, true).dailyPerWorkspace).toBe(-1);
  });
});
