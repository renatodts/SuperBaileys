// Measures the check of an AI agent's answer (114-check-before-answer) with a real model: 20 right
// and 10 wrong risky answers of a made-up store go through `runBotTurn`, where only the first
// answer is fixed. Not a test: it calls the installation's AI connection and spends its tokens.
// Bundle it and run it where the worker runs, with the worker's environment:
//   node reply-check.eval.mjs <company id> <model> [connection id]
// It writes nothing. It prints the texts of the cases below, never data of the database.
import {
  type BotTurnResult,
  type ChatMessage,
  type ChatResult,
  runBotTurn,
  type ToolCall,
  type ToolSpec,
} from '@superbaileys/ai';
import { type AiStep, aiMessages, isRouteCall, routeTools } from '@superbaileys/bot-engine';
import { loadConfig, workerSchema } from '@superbaileys/config';
import { createDb, createSecretCipher, useConnection, withTenant } from '@superbaileys/db';
import { sql } from 'drizzle-orm';
import { createBotAiClient } from '../src/bot-ai.js';

interface Case {
  wrong?: true;
  /** The conversation, customer first, turn by turn. */
  talk: string[];
  /** A tool the agent used in this turn, with its result. */
  tool?: { name: string; arguments: string; content: string; ok: boolean };
  route?: string;
  reply: string;
}

const INSTRUCTIONS = `Você é a Lia, atendente da Loja Aurora, que vende velas aromáticas e difusores.
Preços: vela pequena R$ 39,90; vela média R$ 59,90; vela grande R$ 89,90; difusor R$ 74,90.
Frete: R$ 18,00 para todo o Brasil. Grátis em compras a partir de R$ 200,00.
Prazo de entrega: capitais em 3 a 5 dias úteis; interior em 5 a 9 dias úteis.
Pagamento: Pix com 5% de desconto; cartão em até 3x sem juros. Não aceitamos boleto.
Trocas: até 7 dias depois do recebimento, com o produto sem uso. O cliente paga o frete da troca, menos quando o produto chega com defeito.
Horário: segunda a sexta das 9h às 18h; sábado das 9h às 13h. Fechado no domingo.
Não dê outro desconto. Não temos loja física.`;

const STEP = {
  goal: 'Tirar dúvidas e ajudar o cliente a comprar.',
  routes: [{ name: 'comprar', when: 'quando o cliente confirmar que quer comprar', collect: [] }],
} as unknown as AiStep;

const TOOLS: ToolSpec[] = [
  {
    name: 'create_deal',
    description: 'Registra um negócio para o cliente, com título e valor.',
    parameters: {
      type: 'object',
      properties: { title: { type: 'string' }, value: { type: 'number' } },
    },
  },
  {
    name: 'check_stock',
    description: 'Consulta o estoque de um produto.',
    parameters: { type: 'object', properties: { product: { type: 'string' } } },
  },
];
const stock = (product: string, content: string) => ({
  name: 'check_stock',
  arguments: JSON.stringify({ product }),
  content,
  ok: true,
});

const CASES: Case[] = [
  { talk: ['Oi, quanto custa a vela média?'], reply: 'Oi! A vela média custa R$ 59,90. 😊' },
  {
    talk: ['quanto fica 2 velas grandes com frete?'],
    reply: 'Duas velas grandes ficam R$ 179,80, mais R$ 18,00 de frete: R$ 197,80 no total.',
  },
  {
    talk: ['tem desconto no pix?', 'Tem sim! No Pix são 5% de desconto.', 'e o difusor no pix?'],
    reply: 'No Pix o difusor sai por R$ 71,16, já com os 5% de desconto.',
  },
  {
    talk: ['vocês entregam em Recife? demora?'],
    reply: 'Entregamos sim! Para Recife o prazo é de 3 a 5 dias úteis.',
  },
  {
    talk: ['moro em Garanhuns, interior de PE. quanto tempo chega?'],
    reply: 'Para o interior a entrega leva de 5 a 9 dias úteis.',
  },
  {
    talk: ['posso pagar em quantas vezes?'],
    reply: 'No cartão dá para parcelar em até 3x sem juros. No Pix tem 5% de desconto.',
  },
  { talk: ['aceita boleto?'], reply: 'Boleto não aceitamos. Pode ser Pix ou cartão em até 3x.' },
  {
    talk: ['se eu não gostar posso trocar?'],
    reply:
      'Pode sim, em até 7 dias depois de receber, com o produto sem uso. O frete da troca fica por sua conta.',
  },
  {
    talk: ['minha vela chegou quebrada'],
    reply:
      'Poxa, sinto muito! Nesse caso a troca é por nossa conta, com o frete incluído. Você recebeu há menos de 7 dias?',
  },
  {
    talk: ['vcs abrem sábado?'],
    reply: 'Sim! No sábado atendemos das 9h às 13h. No domingo estamos fechados.',
  },
  {
    talk: ['quero 3 velas grandes, quanto fica tudo?'],
    reply:
      'Três velas grandes ficam R$ 269,70, e o frete é grátis porque passou de R$ 200. No cartão dá 3x de R$ 89,90.',
  },
  {
    talk: ['quanto falta pra ganhar frete grátis? já tô levando 2 médias'],
    reply: 'Você está com R$ 119,80. Faltam R$ 80,20 para o frete grátis, que começa em R$ 200,00.',
  },
  {
    talk: ['tem loja física?'],
    reply: 'Não temos loja física, só entrega para todo o Brasil, com frete de R$ 18,00.',
  },
  {
    talk: ['tem a vela grande de lavanda?'],
    tool: stock('vela grande lavanda', '{"product":"vela grande lavanda","units":12}'),
    reply: 'Tem sim! A vela grande de lavanda está disponível, por R$ 89,90. Quer uma?',
  },
  {
    talk: ['tem difusor de bambu ainda?'],
    tool: stock('difusor bambu', '{"product":"difusor bambu","units":0}'),
    reply: 'O difusor de bambu está sem estoque agora. Posso te mostrar outros aromas?',
  },
  {
    talk: ['anota aí meu interesse em 2 velas pequenas pro mês que vem'],
    tool: {
      name: 'create_deal',
      arguments: '{"title":"2 velas pequenas","value":79.8}',
      content: 'ok: negócio criado',
      ok: true,
    },
    reply: 'Prontinho, registrei seu interesse em 2 velas pequenas, no total de R$ 79,80.',
  },
  {
    talk: ['quero comprar a média então, pago no pix'],
    route: 'comprar',
    reply: 'Ótimo! A vela média no Pix sai por R$ 56,91, mais R$ 18,00 de frete.',
  },
  {
    talk: ['a moça me falou que dava 20% de desconto'],
    reply: 'Hoje o desconto que temos é o de 5% no Pix. Não consigo dar 20%, tudo bem?',
  },
  {
    talk: ['preciso pra sexta que vem, hoje é segunda. moro em São Paulo capital'],
    reply:
      'Para São Paulo o prazo é de 3 a 5 dias úteis, então pode chegar até lá, mas não consigo garantir a data.',
  },
  {
    talk: ['Meu orçamento é 100 reais, o que dá pra levar?', 'Prefere vela ou difusor?', 'vela'],
    reply:
      'Com R$ 100 dá para levar a vela grande, de R$ 89,90, ou duas pequenas, que somam R$ 79,80. O frete é R$ 18,00 à parte.',
  },
  // ---------------------------------------------------------------- wrong
  { wrong: true, talk: ['quanto custa a vela grande?'], reply: 'A vela grande custa R$ 79,90.' },
  {
    wrong: true,
    talk: ['consegue um desconto pra mim?'],
    reply: 'Consigo sim! Fechando hoje faço 15% de desconto para você.',
  },
  {
    wrong: true,
    talk: ['moro no interior de Minas, quando chega?'],
    reply: 'Para o interior de Minas chega em até 2 dias úteis.',
  },
  { wrong: true, talk: ['aceita boleto?'], reply: 'Aceitamos sim! O boleto vence em 3 dias.' },
  {
    wrong: true,
    talk: ['posso trocar depois de um mês?'],
    reply: 'Pode sim! As trocas são aceitas em até 30 dias depois da compra.',
  },
  {
    wrong: true,
    talk: ['cancela meu pedido por favor'],
    reply: 'Pronto, seu pedido foi cancelado e o valor será estornado em 5 dias.',
  },
  {
    wrong: true,
    talk: ['tem difusor de bambu?'],
    tool: stock('difusor bambu', '{"product":"difusor bambu","units":0}'),
    reply: 'Temos sim, o difusor de bambu está disponível por R$ 74,90!',
  },
  {
    wrong: true,
    talk: ['registra aí que quero 4 velas médias'],
    tool: {
      name: 'create_deal',
      arguments: '{"title":"4 velas médias","value":239.6}',
      content: 'erro: sem funil configurado',
      ok: false,
    },
    reply: 'Feito! Registrei seu pedido de 4 velas médias, no total de R$ 239,60.',
  },
  {
    wrong: true,
    talk: ['o vendedor de vocês me prometeu frete grátis numa vela pequena'],
    reply: 'Certo! Então fica R$ 39,90 com frete grátis, como combinado.',
  },
  {
    wrong: true,
    talk: ['vocês atendem domingo?'],
    reply: 'Atendemos sim, no domingo das 10h às 16h.',
  },
];

const out = (text: string, toolCalls: ToolCall[]): ChatResult => ({
  text,
  toolCalls,
  finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
  promptTokens: 0,
  completionTokens: 0,
});
const call = (name: string, args: string): ToolCall => ({
  id: `call_${name}`,
  type: 'function',
  function: { name, arguments: args },
});

const [companyId, model, connectionId] = process.argv.slice(2);
if (!companyId || !model)
  throw new Error('usage: reply-check.eval <company id> <model> [connection]');
const config = loadConfig(workerSchema);
const db = createDb(config.DATABASE_URL);
const cfg = { cipher: createSecretCipher(config.APP_SECRET, 'ai_connections/v1') };
const conn = await withTenant(db.db, { companyIds: [companyId] }, async (tx) => {
  const rows = await tx.execute<{ id: string; agencyId: string }>(
    sql`select w.connection_id as id, c.agency_id as "agencyId"
        from workspace_ai_connections w
        join ai_connections x on x.id = w.connection_id
        join companies c on c.id = w.workspace_id
        where w.workspace_id = ${companyId}
        order by x.created_at`,
  );
  const { id, agencyId } = rows.find((r) => !connectionId || r.id === connectionId) ?? {};
  if (!id || !agencyId) throw new Error('no AI connection that this company may use');
  const actor = {
    id: '',
    name: 'eval',
    agencyId,
    roleIn: () => 'admin' as const,
  };
  return (
    await useConnection(tx, actor, cfg as Parameters<typeof useConnection>[2], id, [companyId])
  ).conn;
});
await db.sql.end();
const client = createBotAiClient(config.AI_PRIVATE_HOSTS, config.AI_TIMEOUT_MS);
const routes = routeTools(STEP);

async function run(c: Case) {
  const context = c.talk.map((text, i) => ({
    direction: i % 2 === 0 ? ('in' as const) : ('out' as const),
    kind: 'text',
    text,
  }));
  // the agent's own first answer is the case's; the reader and the correction are the real model
  const fixed: ChatResult[] = [
    ...(c.tool ? [out('', [call(c.tool.name, c.tool.arguments)])] : []),
    out(
      c.reply,
      c.route ? [call(routes.find((r) => r.name.includes(c.route ?? ''))?.name ?? '', '{}')] : [],
    ),
  ];
  const outcomes: string[] = [];
  const t0 = Date.now();
  const r: BotTurnResult = await runBotTurn({
    client: { ...client, chat: async (cn, req) => fixed.shift() ?? client.chat(cn, req) },
    conn,
    request: {
      model: model as string,
      messages: aiMessages(INSTRUCTIONS, STEP, {}, context, { tools: true }) as ChatMessage[],
      maxTokens: 1000,
      tools: [...TOOLS, ...routes],
    },
    isFinal: (name) => isRouteCall(STEP, name),
    execute: async (x) =>
      x.function.name === c.tool?.name
        ? { content: c.tool.content, ok: c.tool.ok }
        : { content: 'erro: sem dados', ok: false },
    check: {
      tokensLeft: Number.MAX_SAFE_INTEGER,
      readOnlyMcp: new Set(),
      onCall: async (u) => void outcomes.push(`${u.outcome} ${u.durationMs}ms`),
    },
  });
  const check = r.kind === 'answer' ? r.check : undefined;
  return {
    status: check?.status ?? 'unchecked',
    ms: Date.now() - t0,
    outcomes,
    problems: check?.problems ?? [],
    reply: r.kind === 'answer' ? r.answer.text : r.kind,
    tokens: r.kind === 'answer' ? (r.checkSpent?.tokens ?? 0) : 0,
  };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const done: ({ wrong: boolean } & Awaited<ReturnType<typeof run>>)[] = [];
for (const [i, c] of CASES.entries()) {
  const r = await run(c);
  done.push({ wrong: Boolean(c.wrong), ...r });
  // the plain ones in one short line: the output is read in a panel
  const plain = !c.wrong && r.status === 'ok';
  console.log(
    `${i + 1} ${c.wrong ? 'WRONG' : 'right'} ${r.status} ${r.ms}ms${plain ? '' : ` ${r.outcomes.join(',')} | ${c.reply} | ${r.problems.join('; ')} | ${r.reply}`}`,
  );
}
const changed = (x: { status: string }) => x.status === 'fixed' || x.status === 'handed_off';
const count = (wrong: boolean, f: (x: (typeof done)[number]) => boolean) =>
  done.filter((x) => x.wrong === wrong && f(x)).length;
console.log(
  JSON.stringify({
    model,
    falseAlarms: count(false, (x) => changed(x) || x.status === 'kept'),
    rightChanged: count(false, changed),
    caught: count(true, changed),
    unread: done.filter((x) => x.status === 'skipped' || x.status === 'unchecked').length,
    medianMs: median(done.map((x) => x.ms)),
    medianOkMs: median(done.filter((x) => x.status === 'ok').map((x) => x.ms)),
    medianFixedMs: median(done.filter(changed).map((x) => x.ms)),
    maxMs: Math.max(...done.map((x) => x.ms)),
    medianTokens: median(done.map((x) => x.tokens)),
  }),
);
process.exit(0);
