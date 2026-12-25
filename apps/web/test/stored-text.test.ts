import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { eventText } from '../lib/format';
import { storedHttpFailure, storedToolName } from '../lib/server-text';
import { en, pt } from './tr';

// 65-i18n-web criteria 8, 10: a conversation's history stores these texts in Portuguese; the panel
// recognises them. Read from the code that stores them, so a new or changed one fails here.

const source = (file: string) => readFileSync(join(__dirname, '../../../packages', file), 'utf8');
const all = (text: string, find: RegExp) => [...text.matchAll(find)].map((m) => m[1] as string);

describe('texts stored in the history', () => {
  it('names every tool a bot can use', () => {
    const tools = source('bot-engine/src/tools.ts');
    const labels = [
      ...all(tools, /^ {4}label: '([^']+)'/gm),
      ...all(tools, /(?:SKILL|PHOTO)_TOOL_LABEL = '([^']+)'/g),
    ];
    expect(labels).toHaveLength(16);
    for (const label of labels) {
      expect(storedToolName(pt, label)).toBe(label);
      expect(storedToolName(en, label)).not.toBe(label);
    }
  });

  it('says why an HTTP call failed', () => {
    const http = source('db/src/bot-http.ts');
    const texts = all(http.slice(http.indexOf('HTTP_ERROR_TEXT')), /^ {2}\w+: '([^']+\.)',$/gm);
    expect(texts).toHaveLength(12);
    for (const text of [...texts, 'A requisição falhou.', 'O sistema respondeu 404.']) {
      expect(storedHttpFailure(pt, text)).toBe(text);
      expect(storedHttpFailure(en, text)).not.toBe(text);
    }
    expect(storedHttpFailure(en, 'O sistema respondeu 404.')).toContain('404');
  });

  it('keeps what is not ours, and reads whole in English', () => {
    expect(storedToolName(en, 'MCP Estoque: consultar')).toBe('MCP Estoque: consultar');
    const e = { event: 'bot_tools', agentName: 'Vendas', aiAgentName: 'Lia' };
    const tools = ['Calculadora', 'Adicionar etiqueta', 'MCP Estoque: consultar'];
    expect(eventText(en, { ...e, tools })).toBe(
      'Bot · Lia used: Calculator, Add tag, MCP Estoque: consultar',
    );
    expect(eventText(pt, { ...e, tools })).toContain(tools.join(', '));
    const call = { event: 'bot_http', agentName: 'Vendas', site: 'a.com' };
    expect(eventText(en, { ...call, status: 200 })).toMatch(/200$/);
    expect(eventText(en, { ...call, error: 'A resposta é grande demais.' })).not.toContain('é');
  });
});
