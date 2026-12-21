import { describe, expect, it } from 'vitest';
import {
  announcesAction,
  botFollowUp,
  DISCRETION_NOTICE,
  keepsHeld,
  settleFollowUp,
} from '../src/index.js';

// 51-ai-follow-through: what counts as an announcement and which answer leaves the turn.

describe('announcesAction (criteria 4, 5)', () => {
  it.each([
    'Vou verificar o estoque para você, um momento.',
    'Claro! Deixa eu consultar o prazo de entrega aqui.',
    'Só um instante, por favor!',
    'Vou chamar alguém da equipe para te ajudar com isso, só um instante.',
    'Já te confirmo o valor.',
    'Estou buscando as informações do seu pedido...',
    'Vou dar uma olhadinha no catálogo pra você 😊',
    'Um minutinho que já vejo aqui',
    'Perfeito, Ana! Vou calcular o total das 3 velas.',
    'Vou verificar o frete para o seu CEP, tudo bem?',
    'Ok, vou te encaminhar para o setor de vendas agora.',
    'Aguarde um momento enquanto consulto a agenda.',
    'Tudo bem? Vou verificar, um momento',
    'Vou confirmar com a equipe e te retornamos ainda hoje.',
    'Obrigada pelas informações e já vou verificar.',
    'Vou verificar se temos em estoque.',
    'Vou te enviar o link: um momento 🙏',
    'Vou ajustar o bot para perguntar o nome antes.',
  ])('matches: %s', (text) => expect(announcesAction(text)).toBe(true));

  it.each([
    'Me passa seu CPF que já vou verificar o pedido.',
    'Assim que você enviar o comprovante, vou confirmar o pagamento.',
    'Nosso buffet é perfeito para um momento especial em família.',
    'Se quiser, posso verificar o prazo para o seu CEP.',
    'A entrega leva 3 dias. Quando sair, você recebe o código e é só aguardar.',
    'Aguarde o e-mail de confirmação, ele chega em até 1 hora.',
    'Para eu consultar a agenda, qual dia fica melhor?',
    'Você vai verificar as medidas antes de comprar, certo? Temos P, M e G.',
    'Preciso do número do pedido, aí vou consultar para você.',
    'Um momento de relaxamento completo: massagem de 60 min por R$ 150.',
    'Seu pedido já foi verificado e sai amanhã.',
    'Vou ficar feliz em ajudar! Temos velas de lavanda e baunilha.',
    'O técnico já está verificando o aparelho e a loja avisa quando terminar.',
    'Vou verificar. Qual o número do pedido?',
    'Vou te enviar os valores: P sai por R$ 10 e M por R$ 12.',
    'Vou te mandar o link: https://loja.example/vou-verificar',
    'Olá! Como posso ajudar?',
    '',
  ])('does not match: %s', (text) => expect(announcesAction(text)).toBe(false));

  it('reads a long text fast', () => {
    const t0 = performance.now();
    announcesAction('vou ja agora aqui entao '.repeat(4000));
    announcesAction('claro, '.repeat(10_000));
    announcesAction('.'.repeat(50_000));
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('the bot follow-up (criteria 4, 5)', () => {
  const says = (text: string, toolCalls: unknown[] = []) => ({ text, toolCalls });

  it('asks only while nothing but silent tools ran', () => {
    const ask = botFollowUp(['calculadora']);
    const said = says('Vou verificar, um momento.');
    expect(ask(said, [])).toContain('MANTER');
    expect(ask(said, [{ name: 'salvar_campo' }, { name: 'carregar_skill' }])).not.toBeNull();
    expect(ask(said, [{ name: 'criar_negocio' }])).toBeNull();
    expect(ask(said, [{ name: 'mcp_loja_reservar' }])).toBeNull();
    expect(ask(says('Custa R$ 10.'), [])).toBeNull();
  });

  it('names the attendant only where it is offered, and forbids inventing', () => {
    const said = says('Vou chamar alguém da equipe.');
    expect(botFollowUp(['route_atendente'])(said, [])).toContain('route_atendente');
    const without = botFollowUp(['calculadora'])(said, []);
    expect(without).not.toContain('route_atendente');
    expect(without).toContain('Não invente');
  });

  it('never lets the marker or the notice out', () => {
    const held = says('Vou verificar.');
    for (const t of [
      'MANTER',
      'manter.',
      '"MANTER"',
      'OK!',
      '',
      'MANTER\n\nVou ver',
      'O aviso interno diz',
    ]) {
      expect(settleFollowUp(says(t), held)).toBe(held);
      expect(keepsHeld(t)).toBe(true);
    }
    const last = says('Temos 4 velas, ok? Quer que eu separe?');
    expect(settleFollowUp(last, held)).toBe(last);
    expect(settleFollowUp(held, undefined)).toBe(held);
  });

  it('a route taken in silence keeps the held transfer words, never an unrelated promise', () => {
    const route = says('', [{}]);
    const moving = says('Vou te encaminhar para vendas, um momento.');
    expect(settleFollowUp(route, moving)).toEqual({ ...route, text: moving.text });
    expect(settleFollowUp(says('MANTER', [{}]), says('Vou verificar.')).text).toBe('');
  });
});

it('the prompt says so inside the last block (criterion 7)', () => {
  expect(DISCRETION_NOTICE).toContain('faça na mesma resposta');
});
