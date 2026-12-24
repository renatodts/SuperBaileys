import http from 'node:http';
import type { AddressInfo } from 'node:net';

// The AI provider of the demo workspace: an OpenAI-compatible server whose answers are written here, so
// the pictures say the same thing each time and nothing leaves the machine.

interface Asked {
  messages: { role: string; content: string | null }[];
  tools?: { function: { name: string } }[];
}
interface Answer {
  text?: string;
  call?: [tool: string, args: unknown];
}

const PROPOSAL = {
  summary:
    'I built a flow that greets the customer, finds out what they need and hands the quote over to a person.',
  agents: [
    {
      target: 'new:a',
      name: 'Wholesale assistant',
      instructions: 'Answer questions about wholesale orders. Be brief and friendly.',
    },
  ],
  flows: [
    {
      target: 'new:f',
      name: 'Wholesale requests',
      start: 'hello',
      steps: [
        {
          id: 'hello',
          type: 'message',
          text: 'Hi! Thanks for asking about wholesale at Maple & Pine.',
          next: 'chat',
        },
        {
          id: 'chat',
          type: 'ai',
          agentId: 'new:a',
          goal: 'Find out the products, the quantity and when they are needed',
          routes: [
            { name: 'quote', when: 'the customer said what they need', next: 'person' },
            { name: 'question', when: 'it is not about wholesale', next: 'bye' },
          ],
        },
        { id: 'person', type: 'handoff', text: 'Thank you! A colleague will send your quote.' },
        { id: 'bye', type: 'end', text: 'Happy to help. Write to us any time!' },
      ],
    },
  ],
};

function answer({ messages, tools }: Asked): Answer {
  const has = (name: string) => tools?.some((t) => t.function.name === name) ?? false;
  const last = messages.at(-1);
  const said = (messages.filter((m) => m.role === 'user').at(-1)?.content ?? '').toLowerCase();
  if (has('verdict')) {
    return {
      call: [
        'verdict',
        {
          requests: [
            { text: 'Greet and find out what the customer needs', state: 'done' },
            { text: 'Hand over to a person when they want a quote', state: 'done' },
          ],
          problems: [],
        },
      ],
    };
  }
  if (has('propose')) return { call: ['propose', PROPOSAL] };
  if (said.includes('take it') && has('route_buy')) {
    return { call: ['route_buy', { product: 'Wool throw, oatmeal', quantity: '1' }] };
  }
  if (said.includes('sofa') || said.includes('warm')) {
    if (last?.role !== 'tool' && has('search_products')) {
      return { call: ['search_products', { query: 'wool throw sofa', quantity: 1 }] };
    }
    return {
      text: 'Our wool throw in oatmeal is perfect for that: soft, warm and R$249.00. It’s in stock and can ship today. Would you like one?',
    };
  }
  if (said.includes('return')) {
    if (last?.role !== 'tool' && has('search_knowledge')) {
      return { call: ['search_knowledge', { query: 'returns' }] };
    }
    return { text: 'You have 30 days to return it, and the return label is on us.' };
  }
  return { text: 'Hi! What are you looking for today?' };
}

export async function startProvider(): Promise<{ baseUrl: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if ((req.url ?? '').endsWith('/model/info')) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      if ((req.url ?? '').endsWith('/models')) {
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'demo-model' }] }));
        return;
      }
      const { text, call } = answer(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Asked);
      const message = call
        ? {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: call[0], arguments: JSON.stringify(call[1]) },
              },
            ],
          }
        : { role: 'assistant', content: text };
      res.end(
        JSON.stringify({
          choices: [{ index: 0, message, finish_reason: call ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 420, completion_tokens: 38 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
