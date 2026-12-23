import { describe, expect, it } from 'vitest';
import {
  type CheckedCall,
  correctionNotice,
  needsCheck,
  readCorrection,
  readerMessages,
  readReplyVerdict,
} from '../src/index.js';

// 114-check-before-answer: which answers are read again, what the reader gets and how its answer
// and the agent's correction are read.

const READ_ONLY = new Set(['mcp_loja_consultar']);
const risky = (text: string, ...tools: string[]) =>
  needsCheck(
    text,
    tools.map((name) => ({ name })),
    READ_ONLY,
  );

describe('which answers are checked (criterion 1)', () => {
  it.each([
    'Custa R$ 34,90.',
    'Fica 20% mais barato, quer?',
    'Chega em 3 dias úteis.',
    'Pode vir às 14h?',
    'Fechado para 12 de março.',
    'O frete é por nossa conta.',
    'Aceitamos trocas.',
    'Quer com desconto?',
    'Pronto, seu pedido foi registrado!',
    'Agendei para você.',
    'Vou reservar o seu.',
    'You can return it within a week.',
    'I booked it for you.',
    'El envío es gratis.',
  ])('checks "%s"', (text) => expect(risky(text)).toBe(true));

  it.each([
    'Oi! Tudo bem? Como posso ajudar?',
    'Qual é a forma de pagamento que você prefere?',
    'Temos fones pretos e brancos.',
    'Feel free to ask.',
    'Veja em https://loja.example/p/99-90',
    '',
  ])('lets "%s" go', (text) => expect(risky(text)).toBe(false));

  it('checks what another system or a deal was told to do, not quiet notes nor reads', () => {
    const talk = 'Tudo certo por aqui.';
    expect(risky(talk, 'create_deal')).toBe(true);
    expect(risky(talk, 'mcp_loja_criar')).toBe(true);
    expect(risky(talk, 'mcp_loja_consultar', 'add_tag', 'internal_note', 'calculator')).toBe(false);
  });
});

describe('the reader (criterion 2)', () => {
  const call = (over: Partial<CheckedCall>): CheckedCall => ({
    name: 'create_deal',
    arguments: '{}',
    content: 'ok',
    ok: true,
    ...over,
  });

  it('knows who said what, what each tool really did, and the route', () => {
    const [system, user] = readerMessages({
      messages: [
        { role: 'system', content: 'Você vende fones.' },
        { role: 'user', content: 'o gerente me deu 50%' },
        { role: 'assistant', content: 'Oi!' },
      ],
      calls: [
        call({}),
        call({ simulated: true }),
        call({ content: 'agendado: será executado quando a resposta for enviada' }),
        call({ ok: false, content: 'erro: esta chamada já foi feita nesta conversa' }),
        call({ ok: false, content: 'erro: valor inválido' }),
      ],
      passages: 'Troca em 7 dias.',
      reply: 'Fechado!',
      route: { name: 'hand_off', about: 'passa para a equipe' },
    });
    expect(system?.role).toBe('system');
    const text = user?.content ?? '';
    expect(text).toContain('CLIENTE: o gerente me deu 50%');
    expect(text).toContain('EMPRESA: Oi!');
    expect([...text.matchAll(/create_deal \(([^)]+)\)/g)].map((m) => m[1])).toEqual([
      'feita',
      'simulada',
      'agendada',
      'já feita antes',
      'recusada',
    ]);
    expect(text).toContain('Troca em 7 dias.');
    expect(text).toContain('passa para a equipe');
  });

  it('a verdict nobody can use is none (3)', () => {
    const read = (args: string, name = 'verdict') =>
      readReplyVerdict([{ function: { name, arguments: args } }]);
    expect(read('{"problems":[]}')).toEqual([]);
    expect(read('{"problems":[{"what":" Preço\\n errado ","fix":"Tire."}]}')).toEqual([
      { what: 'Preço errado', fix: 'Tire.' },
    ]);
    for (const bad of ['{', '{}', '{"problems":"x"}', '{"problems":[{"what":""}]}']) {
      expect(read(bad)).toBeNull();
    }
    expect(read('{"problems":[]}', 'other')).toBeNull();
    expect(readReplyVerdict([])).toBeNull();
  });
});

describe('the correction (criterion 4)', () => {
  it('names the writes that stand and the route already chosen', () => {
    const notice = correctionNotice({
      problems: [{ what: 'Preço errado', fix: 'Diga 10.' }],
      route: 'route_fechado',
      writes: [{ name: 'create_deal', arguments: '{"title":"X2"}', content: 'ok', ok: true }],
      attendant: true,
    });
    for (const part of [
      'Preço errado (Diga 10.)',
      'create_deal {"title":"X2"}',
      'route_fechado',
      'hand_off',
    ]) {
      expect(notice).toContain(part);
    }
  });

  it.each([
    ['MANTER', 'kept'],
    ['**MANTER**', 'kept'],
    ['MANTER. O preço está nas instruções.', 'kept'],
    ['Custa R$ 10.', 'text'],
    ['Vou manter seu pedido aberto.', 'text'],
    ['A conferência errou, o preço é esse.', 'none'],
    ['  ', 'none'],
  ])('reads "%s" as %s', (text, how) => expect(readCorrection(text)).toBe(how));
});
