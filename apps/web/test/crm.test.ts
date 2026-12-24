import { describe, expect, it } from 'vitest';
import {
  activityText,
  changedFields,
  contactName,
  crmErrorText,
  exportFileName,
  exportNotes,
  type FieldDef,
  fieldValueLabel,
  joinedText,
  keyFromLabel,
  pairUseText,
  phoneLabel,
  reviewText,
  sameTagName,
  statusLabel,
  suggestionErrorText,
  webLink,
} from '../lib/crm';
import { pt } from './tr';

// 08-crm presentation helpers (criteria 2, 8, 22, 24, 28, 30).

describe('phoneLabel and contactName (criteria 2, 8)', () => {
  it('formats Brazilian numbers, keeps others international, names the missing ones', () => {
    expect(phoneLabel(pt, '5511987654321')).toBe('+55 11 98765-4321');
    expect(phoneLabel(pt, '551134567890')).toBe('+55 11 3456-7890');
    expect(phoneLabel(pt, '351912345678')).toBe('+351912345678');
    expect(phoneLabel(pt, null)).toBe('Sem telefone');
    expect(contactName(pt, null)).toBe('Sem nome');
    expect(contactName(pt, '  ')).toBe('Sem nome');
    expect(contactName(pt, 'Ana')).toBe('Ana');
  });
});

describe('keyFromLabel (criterion 22)', () => {
  it('derives a valid key', () => {
    expect(keyFromLabel('Data de nascimento')).toBe('data_de_nascimento');
    expect(keyFromLabel('CPF / CNPJ')).toBe('cpf_cnpj');
    expect(keyFromLabel('Ação')).toBe('acao');
    expect(keyFromLabel('1º contato')).toBe('contato');
    expect(keyFromLabel('x'.repeat(60))).toHaveLength(40);
  });
});

describe('fieldValueLabel (criteria 24, 27)', () => {
  const def = (type: FieldDef['type'], options: string[] = []): FieldDef => ({
    id: 'f',
    key: 'k',
    label: 'L',
    type,
    options,
    position: 0,
  });
  it('shows values by type and marks a removed option', () => {
    expect(fieldValueLabel(pt, def('number'), 1234.5)).toBe('1.234,5');
    expect(fieldValueLabel(pt, def('date'), '2026-02-28')).toBe('28/02/2026');
    expect(fieldValueLabel(pt, def('select', ['Ouro']), 'Ouro')).toBe('Ouro');
    expect(fieldValueLabel(pt, def('select', ['Ouro']), 'Prata')).toBe('Prata (opção removida)');
    expect(fieldValueLabel(pt, def('text'), undefined)).toBe('');
  });
});

describe('statusLabel (criterion 28)', () => {
  it('names the owner of an open conversation', () => {
    const base = {
      id: 'c',
      number: { id: 'n', label: 'Balcão' },
      lastMessageAt: '',
      preview: null,
    };
    expect(
      statusLabel(pt, {
        ...base,
        status: 'waiting',
        owner: { type: 'none', id: null, name: null },
      }),
    ).toBe('Aguardando');
    expect(
      statusLabel(pt, { ...base, status: 'open', owner: { type: 'user', id: 'u', name: 'Ana' } }),
    ).toBe('Em atendimento por Ana');
    expect(
      statusLabel(pt, {
        ...base,
        status: 'resolved',
        owner: { type: 'none', id: null, name: null },
      }),
    ).toBe('Resolvida');
  });
});

describe('activityText (criterion 30)', () => {
  const row = (action: string, detail: Record<string, unknown>) => ({
    id: 'a',
    action,
    actorName: 'Ana',
    detail,
    createdAt: '',
  });
  it('writes one sentence per change', () => {
    expect(
      activityText(
        pt,
        row('contact.update', { changes: [{ field: 'Nome', from: 'Maria', to: 'Maria Souza' }] }),
      ),
    ).toBe("Ana mudou Nome de 'Maria' para 'Maria Souza'");
    expect(
      activityText(
        pt,
        row('contact.update', { changes: [{ field: 'Plano', from: null, to: 'Ouro' }] }),
      ),
    ).toBe("Ana preencheu Plano com 'Ouro'");
    expect(
      activityText(
        pt,
        row('contact.update', { changes: [{ field: 'Plano', from: 'Ouro', to: null }] }),
      ),
    ).toBe("Ana apagou Plano (era 'Ouro')");
    // 60-contact-merge criteria 10, 17
    expect(
      activityText(
        pt,
        row('contact.update', {
          changes: [{ field: 'Telefone', from: '5511987654329', to: '5511987654321' }],
        }),
      ),
    ).toBe("Ana mudou Telefone de '+55 11 98765-4329' para '+55 11 98765-4321'");
    expect(
      activityText(
        pt,
        row('contact.merge', {
          other: { id: 'x', name: 'Rui Lima', phone: null },
          lost: [
            { field: 'Nome', value: 'Rui Lima' },
            { field: 'Telefone', value: '5511987654329' },
          ],
        }),
      ),
    ).toBe(
      'Ana mesclou o contato Rui Lima neste. Não ficou: Nome: Rui Lima; Telefone: +55 11 98765-4329',
    );
    expect(activityText(pt, row('contact.tag_add', { tag: 'VIP' }))).toBe(
      'Ana adicionou a etiqueta VIP',
    );
    expect(activityText(pt, row('contact.tag_remove', { tag: 'VIP' }))).toBe(
      'Ana removeu a etiqueta VIP',
    );
    expect(activityText(pt, row('contact.import', { created: true }))).toBe(
      'Ana importou o contato por CSV',
    );
    expect(activityText(pt, row('contact.import', { created: false }))).toBe(
      'Ana atualizou o contato por CSV',
    );
    expect(activityText(pt, row('contact.create', {}))).toBe('Ana criou o contato');
  });
});

describe('user text is never HTML (criterion 49a, PO Q10d)', () => {
  it('renders a <script> tag name as text', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { TagChips } = await import('../app/contacts/contacts');
    const html = renderToStaticMarkup(
      createElement(TagChips, {
        tags: [{ id: 't1', name: '<script>alert(1)</script>', color: 'red' }],
      }),
    );
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('no CRM or inbox screen injects HTML', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = join(__dirname, '../app');
    const files = [
      ...readdirSync(join(root, 'contacts'), { recursive: true })
        .map(String)
        .filter((f) => f.endsWith('.tsx'))
        .map((f) => join(root, 'contacts', f)),
      join(root, 'inbox.tsx'),
    ];
    for (const f of files) expect(readFileSync(f, 'utf8')).not.toContain('dangerouslySetInnerHTML');
  });
});

describe('changedFields (criterion 48, review finding 2)', () => {
  it('sends only what the user changed, not what a colleague saved meanwhile', () => {
    const base = { plano: 'Ouro', cpf: '123', nota: 'x' };
    const draft = { plano: 'Prata', cpf: '123', nota: '' };
    expect(changedFields(['plano', 'cpf', 'nota'], base, draft)).toEqual({
      plano: 'Prata',
      nota: null,
    });
  });
});

describe('joinedText (60-contact-merge criterion 1)', () => {
  it('names who answers and who stops', () => {
    const j = { number: 'Loja', owner: null, loses: null };
    expect(joinedText(pt, j)).toBe('As duas conversas do número Loja viram uma.');
    expect(joinedText(pt, { ...j, owner: 'Bia', loses: 'Ana' })).toBe(
      'As duas conversas do número Loja viram uma, com Bia. Ana deixa de atender.',
    );
  });
});

describe('new field types (61-crm-tools criterion 17)', () => {
  const def = (type: FieldDef['type'], options: string[] = []): FieldDef => ({
    id: 'f',
    key: 'k',
    label: 'K',
    type,
    options,
    position: 0,
  });

  it('shows amounts, lists and removed choices in words', () => {
    expect(fieldValueLabel(pt, def('money'), 1234.5).replace(/\s/g, ' ')).toBe('R$ 1.234,50');
    expect(fieldValueLabel(pt, def('multiselect', ['A', 'B']), ['A', 'C'])).toBe(
      'A, C (opção removida)',
    );
    expect(fieldValueLabel(pt, def('boolean'), 'Sim')).toBe('Sim');
    expect(fieldValueLabel(pt, def('multiselect', ['A']), undefined)).toBe('');
  });

  it('links only to web addresses', () => {
    expect(webLink('https://a.com')).toBe('https://a.com');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', '//a.com', 'a.com', 3, null]) {
      expect(webLink(bad)).toBeNull();
    }
  });
});

describe('export (61-crm-tools criteria 8, 11)', () => {
  it('names the file by workspace and day', () => {
    const day = new Date(2026, 11, 2);
    expect(exportFileName(pt, 'Padaria São João', day)).toBe(
      'contatos-padaria-sao-joao-2026-12-02.csv',
    );
    expect(exportFileName(pt, '🍞', day)).toBe('contatos-espaco-2026-12-02.csv');
  });

  it('says what the import cannot take back', () => {
    expect(exportNotes(pt, 0, null)).toEqual([]);
    expect(exportNotes(pt, 10_000, 5 * 1024 * 1024)).toHaveLength(1);
    expect(exportNotes(pt, 10_001, null)).toHaveLength(2);
    expect(exportNotes(pt, 10, 5 * 1024 * 1024 + 1)).toHaveLength(2);
  });

  it('explains a file with too many contacts by its limit', () => {
    expect(crmErrorText(pt, 'too_many_rows', { max: 50_000 })).toContain('mais de 50.000 contatos');
    expect(crmErrorText(pt, 'too_many_rows')).toContain('10.000 linhas');
  });
});

describe('suggested and similar tags (64-tag-suggestions)', () => {
  it('knows the name of an existing tag as the api does (9)', () => {
    expect(sameTagName(' Reclamação  grave', 'reclamacao GRAVE')).toBe(true);
    expect(sameTagName('VIP', 'Vips')).toBe(false);
  });

  it('says what starts using the tag that stays (13)', () => {
    expect(pairUseText(pt, { name: 'Vips', flows: [], agents: [] })).toEqual([]);
    expect(pairUseText(pt, { name: 'Vips', flows: ['Principal'], agents: ['Ana', 'Bia'] })).toEqual(
      [
        'O bot Principal passa a usar a etiqueta que fica.',
        'Os agentes Ana, Bia passam a usar a etiqueta que fica.',
      ],
    );
  });

  it('says what waits for a decision (114-tags-one-tab 2)', () => {
    const text = (names: number, pairs: number) =>
      reviewText(pt, { names: Array(names).fill(0), pairs: Array(pairs).fill(0) });
    expect(text(0, 0)).toBeNull();
    expect(text(1, 0)).toBe('1 etiqueta sugerida');
    expect(text(0, 100)).toBe('100+ pares de etiquetas parecidas');
    expect(text(3, 1)).toBe('3 etiquetas sugeridas e 1 par de etiquetas parecidas');
  });

  it('names a decided suggestion and falls back to the CRM texts', () => {
    expect(suggestionErrorText(pt, 'not_found')).toBe('Esta sugestão já foi resolvida.');
    expect(suggestionErrorText(pt, 'tags_changed')).toContain('Tente de novo');
    expect(suggestionErrorText(pt, 'limit_reached')).toBe(
      'Limite de 100 etiquetas por workspace atingido.',
    );
  });
});
