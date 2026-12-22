import { describe, expect, it } from 'vitest';
import { tagKey, tagsAlike } from '../src/tag-similar.js';

// 64-tag-suggestions criteria 3, 11: which names are the same and which look alike.

describe('tagKey', () => {
  it.each([
    ['Lead quente', 'leads-quentes'],
    ['Reclamação', 'RECLAMACOES'],
    ['Follow up', 'followup'],
    ['Comprador', 'compradores'],
    ['Mestre', 'mestres'],
    ['Homem', 'homens'],
    ['Pedido especial', 'pedidos especiais'],
    ['🔥', '🔥 '],
  ])('%s is %s', (a, b) => expect(tagKey(a)).toBe(tagKey(b)));

  it.each([
    ['Lote 1 2', 'Lote 12'],
    ['🔥', '⭐'],
    ['Mais', 'Mal'],
    ['Não comprou', 'Comprou'],
  ])('%s is not %s', (a, b) => expect(tagKey(a)).not.toBe(tagKey(b)));
});

describe('tagsAlike', () => {
  it.each([
    ['Lead quente', 'leads-quentes', 'spelling'],
    ['Reclamação', 'Reclamações', 'spelling'],
    ['Cliente VIP', 'VIP', 'words'],
    ['Pedido em aberto', 'Aberto pedido', 'words'],
    ['Orçamento', 'Orcamneto', 'spelling'],
    ['Interessado', 'Interessada', 'spelling'],
    // accepted: a person decides
    ['Contratado', 'Contatado', 'spelling'],
  ])('%s and %s look alike (%s)', (a, b, reason) => {
    expect(tagsAlike(a, b)).toBe(reason);
    expect(tagsAlike(b, a)).toBe(reason);
  });

  it.each([
    ['Lote 1', 'Lote 2'],
    ['Ativo', 'Inativo'],
    ['Cliente ativo', 'Cliente inativo'],
    ['Com entrega', 'Sem entrega'],
    ['Lead quente', 'Lead frio'],
    ['Comprou', 'Não comprou'],
    ['Cliente', 'Ex-cliente'],
    ['Cliente', 'Contato'],
    ['Cliente novo', 'Cliente antigo'],
    ['Campanha junho', 'Campanha julho'],
    ['Turma A', 'Turma E'],
    ['Turma A', 'Turma B'],
    ['Turma', 'Turma A'],
    ['Regular', 'Irregular'],
    ['🔥', '⭐'],
  ])('%s and %s do not', (a, b) => {
    expect(tagsAlike(a, b)).toBeNull();
    expect(tagsAlike(b, a)).toBeNull();
  });
});
