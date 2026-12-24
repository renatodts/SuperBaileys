import { randomUUID } from 'node:crypto';
// The demo workspace of the screenshots (126-readme-screenshots), run by `pnpm screenshots`. Everything here
// is invented: phones are of the 555-01xx range, kept for fiction, and addresses are of example.com.
import { createDb, hashPassword, schema, withSystem } from '@superbaileys/db';
import { DEMO_EMAIL, DEMO_PASSWORD, DEMO_SUPER_EMAIL, type Demo } from './data.js';

const url = process.env.DATABASE_OWNER_URL;
if (!url) throw new Error('DATABASE_OWNER_URL is required');

const minutes = (n: number) => new Date(Date.now() - n * 60_000);
const HOUR = 60;
const DAY = 24 * HOUR;
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

type Extra = Partial<typeof schema.messages.$inferInsert>;
/** One line of a conversation: who wrote it (`in`, `bot`, an agent, `note:` an agent), its text, and more. */
type Line = [who: string, text: string, extra?: Extra];

const event = (name: string, more: Record<string, unknown> = {}): Line => [
  'event',
  '',
  { payload: { event: name, ...more } },
];

interface Chat {
  contact: string;
  /** Minutes since the last message. */
  ago: number;
  owner?: string;
  status?: 'waiting' | 'open' | 'resolved';
  department?: string;
  unread?: number;
  number?: 'shop' | 'support';
  lines: Line[];
}

const PEOPLE: [name: string, city: string, tags: string[], home: string, email: string][] = [
  ['Sofia Marshall', 'Portland', ['VIP', 'Returning'], 'House', 'sofia@example.com'],
  ['James Whitaker', 'Austin', ['Wholesale'], 'Business', 'james@example.com'],
  ['Ava Lindqvist', 'Seattle', ['Gift'], 'Apartment', 'ava@example.com'],
  ['Daniel Okafor', 'Chicago', ['Returning'], 'Apartment', 'daniel@example.com'],
  ['Grace Kim', 'San Diego', ['Newsletter'], 'House', 'grace@example.com'],
  ['Lucas Moretti', 'Boston', ['Interior design'], 'Business', 'lucas@example.com'],
  ['Hannah Weiss', 'Denver', ['Gift', 'Newsletter'], 'House', 'hannah@example.com'],
  ['Priya Nair', 'Atlanta', ['VIP'], 'Apartment', 'priya@example.com'],
  ['Ethan Brooks', 'Nashville', [], 'House', 'ethan@example.com'],
  ['Chloe Martin', 'Savannah', ['Returning'], 'Apartment', 'chloe@example.com'],
  ['Owen Gallagher', 'Portland', ['Wholesale'], 'Business', 'owen@example.com'],
  ['Mei Tanaka', 'Oakland', ['Newsletter'], 'Apartment', 'mei@example.com'],
];

const CHATS: Chat[] = [
  {
    contact: 'Sofia Marshall',
    ago: 1,
    owner: 'emma',
    department: 'Sales',
    lines: [
      ['in', 'Hi! I’m furnishing our new living room and love your walnut table lamp 😍'],
      [
        'in',
        'Do you have two of them in stock? And something warm for the sofa?',
        { payload: { reactions: { a: '❤️' } } },
      ],
      event('take', { actorName: 'Emma Clarke' }),
      [
        'emma',
        'Hi Sofia, congratulations on the new place! Yes, we have both lamps ready to ship.',
      ],
      [
        'emma',
        'For the sofa I’d go with the wool throw in oatmeal. It looks lovely next to walnut.',
      ],
      [
        'note:emma',
        'New home, moving in on Friday. Offer free shipping if she takes the throw too.',
      ],
      [
        'in',
        '',
        {
          kind: 'audio',
          text: null,
          payload: {
            media: {
              status: 'stored',
              key: 'demo/voice.ogg',
              mimetype: 'audio/ogg; codecs=opus',
              seconds: 11,
              ptt: true,
              size: 21_000,
            },
            transcript: {
              status: 'done',
              text: 'That sounds perfect, let’s do the two lamps and the throw. Could it all arrive before Friday?',
              attempt: '00000000-0000-4000-8000-000000000001',
              at: new Date().toISOString(),
            },
          },
        },
      ],
      ['emma', 'It can! I’ll put the order together and send you the payment link here.'],
      ['in', 'You’re the best, thank you! 🙌'],
    ],
  },
  {
    contact: 'James Whitaker',
    ago: 6,
    status: 'waiting',
    department: 'Sales',
    unread: 2,
    lines: [
      ['in', 'Good morning! Do you have wholesale prices for the stoneware mugs?'],
      ['in', 'We’d need about 60 for our café.'],
    ],
  },
  {
    contact: 'Ava Lindqvist',
    ago: 14,
    owner: 'emma',
    department: 'Sales',
    unread: 1,
    lines: [
      ['in', 'Can you gift wrap the candle set?'],
      ['emma', 'Of course! Would you like a handwritten card with it?'],
      ['in', 'Yes please, that would be lovely'],
    ],
  },
  {
    contact: 'Daniel Okafor',
    ago: 25,
    owner: 'noah',
    department: 'Support',
    number: 'support',
    lines: [
      ['in', 'Hi, the cushion cover I got is the wrong size'],
      [
        'noah',
        'I’m sorry about that, Daniel. The right one ships today and you can keep the other.',
      ],
    ],
  },
  {
    contact: 'Grace Kim',
    ago: 38,
    owner: 'emma',
    department: 'Sales',
    lines: [
      ['in', 'Is the linen throw machine washable?'],
      ['emma', 'It is! 30 degrees, gentle cycle, and hang it to dry.'],
      ['in', 'Great, ordering it tonight'],
    ],
  },
  {
    contact: 'Lucas Moretti',
    ago: 52,
    owner: 'olivia',
    department: 'Sales',
    lines: [
      ['in', 'Here’s the mood board for the hotel lobby. We’d need 12 lamps.'],
      ['olivia', 'Beautiful project! I’ll send you a proposal this afternoon.'],
    ],
  },
  {
    contact: 'Priya Nair',
    ago: 75,
    owner: 'emma',
    department: 'Sales',
    lines: [
      ['in', 'The vase arrived and it’s gorgeous ✨'],
      ['emma', 'That makes my day, thank you Priya!'],
    ],
  },
  {
    contact: 'Hannah Weiss',
    ago: 96,
    status: 'waiting',
    department: 'Support',
    unread: 1,
    number: 'support',
    lines: [['in', 'Could I change the delivery address of my order?']],
  },
  {
    contact: 'Ethan Brooks',
    ago: 3 * HOUR,
    owner: 'noah',
    lines: [
      ['in', 'Do you ship to Canada?'],
      ['noah', 'We do! It takes 5 to 8 working days.'],
    ],
  },
  {
    contact: 'Chloe Martin',
    ago: 2 * DAY,
    status: 'resolved',
    lines: [
      ['in', 'Has my serving board shipped?'],
      ['emma', 'It left today! I’m sending you the tracking code.'],
    ],
  },
  {
    contact: 'Mei Tanaka',
    ago: 3 * DAY,
    status: 'resolved',
    lines: [['in', 'Perfect, thank you']],
  },
];

const DEALS: [
  contact: string,
  title: string,
  cents: number,
  stage: number,
  owner: string,
  close: number,
][] = [
  ['James Whitaker', '60 stoneware mugs for the café', 348_000, 0, 'emma', 9],
  ['Ethan Brooks', 'Reading corner set', 64_900, 0, 'noah', 6],
  ['Grace Kim', 'Linen throw and cushions', 53_700, 0, 'emma', 4],
  ['Ava Lindqvist', 'Candle gift set', 18_900, 1, 'emma', 2],
  ['Hannah Weiss', 'Housewarming gifts', 42_500, 1, 'olivia', 7],
  ['Lucas Moretti', '12 lamps for the hotel lobby', 1_068_000, 2, 'olivia', 12],
  ['Owen Gallagher', 'Window display for spring', 726_000, 2, 'noah', 15],
  ['Mei Tanaka', 'Balcony planters', 38_700, 2, 'emma', 5],
  ['Priya Nair', 'Dining room refresh', 287_400, 3, 'emma', 3],
  ['Daniel Okafor', 'Bedroom lamps, pair', 178_000, 3, 'noah', 1],
];

const FLOWS = ['Welcome and orders', 'After hours', 'Returns'] as const;

const owner = createDb(url, { max: 2 });
try {
  const hash = await hashPassword(DEMO_PASSWORD);
  const seen = new Date().toISOString();
  const ids = await withSystem(owner.db, async (tx): Promise<Demo> => {
    /** One row, or the seed stops. */
    const one = <T>(rows: T[]): T => {
      if (!rows[0]) throw new Error('seed');
      return rows[0];
    };
    await tx
      .insert(schema.instanceSettings)
      .values({ id: 1, mode: 'business', branding: { appName: 'SuperBaileys' } })
      .onConflictDoUpdate({ target: schema.instanceSettings.id, set: { mode: 'business' } });
    const workspace = one(
      await tx
        .insert(schema.workspaces)
        .values({ name: 'Maple & Pine', isDefault: true, timezone: 'America/New_York' })
        .returning(),
    );
    const workspaceId = workspace.id;
    const team: Record<string, { id: string; name: string }> = {};
    for (const [key, name, email, role] of [
      ['emma', 'Emma Clarke', DEMO_EMAIL, 'admin'],
      ['noah', 'Noah Bennett', 'noah@example.com', 'agent'],
      ['olivia', 'Olivia Reyes', 'olivia@example.com', 'agent'],
    ] as const) {
      const user = one(
        await tx
          .insert(schema.users)
          .values({
            name,
            email,
            passwordHash: hash,
            locale: 'en',
            onboarding: { tour: seen, steps: seen },
          })
          .returning(),
      );
      team[key] = { id: user.id, name };
      await tx.insert(schema.workspaceMembers).values({ workspaceId, userId: user.id, role });
    }
    await tx.insert(schema.users).values({
      name: 'Platform admin',
      email: DEMO_SUPER_EMAIL,
      passwordHash: hash,
      locale: 'en',
      isSuperAdmin: true,
      onboarding: { tour: seen, steps: seen },
    });
    const person = (key: string) => {
      const p = team[key];
      if (!p) throw new Error(`no ${key}`);
      return p;
    };

    const departments: Record<string, string> = {};
    for (const name of ['Sales', 'Support']) {
      const q = one(
        await tx
          .insert(schema.departments)
          .values({ workspaceId, name, autoAssign: name === 'Sales' })
          .returning(),
      );
      departments[name] = q.id;
      await tx
        .insert(schema.departmentMembers)
        .values(
          Object.values(team).map((u) => ({ departmentId: q.id, userId: u.id, workspaceId })),
        );
    }
    const numbers: Record<string, string> = {};
    for (const [key, label, phone, department] of [
      ['shop', 'Shop', '12025550110', 'Sales'],
      ['support', 'Support', '12025550111', 'Support'],
    ] as const) {
      const n = one(
        await tx
          .insert(schema.waNumbers)
          .values({
            workspaceId,
            label,
            phone,
            desiredState: 'running',
            status: 'connected',
            // no gateway runs here to renew it
            lastSeenAt: new Date(Date.now() + 86_400_000),
            departmentId: departments[department] ?? null,
          })
          .returning(),
      );
      numbers[key] = n.id;
    }
    const shop = numbers.shop as string;

    const tags: Record<string, string> = {};
    for (const [name, color] of [
      ['VIP', '#b45309'],
      ['Returning', '#17624e'],
      ['Wholesale', '#2366a2'],
      ['Gift', '#be185d'],
      ['Interior design', '#7c3aed'],
      ['Newsletter', '#475569'],
    ] as const) {
      tags[name] = one(
        await tx.insert(schema.tags).values({ workspaceId, name, color }).returning(),
      ).id;
    }
    await tx.insert(schema.customFields).values(
      (
        [
          ['email', 'E-mail', 'email', []],
          ['city', 'City', 'text', []],
          ['home', 'Type of home', 'select', ['House', 'Apartment', 'Business']],
          ['style', 'Favorite style', 'text', []],
          ['birthday', 'Birthday', 'date', []],
        ] as const
      ).map(([key, label, type, options], position) => ({
        workspaceId,
        key,
        label,
        type,
        options: [...options],
        position,
      })),
    );

    const contacts: Record<string, string> = {};
    for (const [i, [name, city, wears, home, email]] of PEOPLE.entries()) {
      const phone = `120255501${20 + i}`;
      const c = one(
        await tx
          .insert(schema.contacts)
          .values({
            workspaceId,
            name,
            phone,
            jid: `${phone}@s.whatsapp.net`,
            customFields: {
              email,
              city,
              home,
              ...(i === 0 ? { style: 'Warm, natural wood', birthday: '1991-04-18' } : {}),
            },
            createdAt: minutes(40 * DAY - i * DAY),
          })
          .returning(),
      );
      contacts[name] = c.id;
      if (wears.length > 0) {
        await tx.insert(schema.contactTags).values(
          wears.map((t) => ({
            contactId: c.id,
            tagId: tags[t] as string,
            workspaceId,
            createdBy: person('emma').id,
          })),
        );
      }
    }
    const contactOf = (name: string) => {
      const id = contacts[name];
      if (!id) throw new Error(`no contact ${name}`);
      return id;
    };

    const write = async (
      conversationId: string,
      waNumberId: string,
      lines: Line[],
      ago: number,
      gap = 2,
    ) => {
      await tx.insert(schema.messages).values(
        lines.map(([who, text, extra], i) => {
          const at = minutes(ago + (lines.length - 1 - i) * gap);
          const note = who.startsWith('note:');
          const agent = team[note ? who.slice(5) : who];
          const base = { workspaceId, conversationId, waNumberId, createdAt: at, text };
          if (who === 'event') {
            return {
              ...base,
              text: null,
              direction: 'internal' as const,
              authorType: 'system' as const,
              kind: 'event',
              ...extra,
            };
          }
          if (note && agent) {
            return {
              ...base,
              direction: 'internal' as const,
              authorType: 'user' as const,
              authorUserId: agent.id,
              kind: 'note',
              ...extra,
            };
          }
          return {
            ...base,
            waMessageId: `DEMO-${randomUUID()}`,
            waTimestamp: at,
            kind: 'text',
            ...(who === 'in'
              ? { direction: 'in' as const, authorType: 'contact' as const }
              : {
                  direction: 'out' as const,
                  authorType: agent ? ('user' as const) : ('bot' as const),
                  authorUserId: agent?.id ?? null,
                  status: 'read' as const,
                }),
            ...extra,
          };
        }),
      );
    };

    const conversations: Record<string, string> = {};
    for (const chat of CHATS) {
      const number = numbers[chat.number ?? 'shop'] as string;
      const last = chat.lines.at(-1);
      const mine = chat.owner ? person(chat.owner) : null;
      const status = chat.status ?? 'open';
      const c = one(
        await tx
          .insert(schema.conversations)
          .values({
            workspaceId,
            waNumberId: number,
            contactId: contactOf(chat.contact),
            status,
            ownerType: mine ? 'user' : 'none',
            ownerUserId: mine?.id ?? null,
            departmentId: chat.department ? (departments[chat.department] ?? null) : null,
            unreadCount: chat.unread ?? 0,
            lastMessagePreview: last?.[1] ?? '',
            lastMessageAt: minutes(chat.ago),
          })
          .returning(),
      );
      conversations[chat.contact] = c.id;
      await write(c.id, number, chat.lines, chat.ago);
    }

    // a group of the shop's suppliers
    const group = one(
      await tx
        .insert(schema.waGroups)
        .values({
          workspaceId,
          waNumberId: shop,
          jid: '120363000000000121@g.us',
          subject: 'Spring market 🌿',
          description: 'Stalls, deliveries and opening hours of the market on Saturday.',
          size: 5,
          metadataAt: new Date(),
        })
        .returning(),
    );
    const members: [string, string, 'admin' | 'member'][] = [
      ['300000000000001@lid', 'Rosa Delgado', 'admin'],
      ['300000000000002@lid', 'Theo Larsen', 'member'],
      ['300000000000003@lid', 'Nadia Haddad', 'member'],
      ['300000000000004@lid', 'Marcus Bell', 'member'],
    ];
    await tx
      .insert(schema.waGroupParticipants)
      .values(
        members.map(([jid, name, admin]) => ({ workspaceId, groupId: group.id, jid, name, admin })),
      );
    const said = (n: number, more: Record<string, unknown> = {}): Extra => ({
      payload: { sender: { jid: members[n]?.[0], name: members[n]?.[1] }, ...more },
    });
    const groupChat = one(
      await tx
        .insert(schema.conversations)
        .values({
          workspaceId,
          waNumberId: shop,
          groupId: group.id,
          status: 'open',
          ownerType: 'user',
          ownerUserId: person('emma').id,
          lastMessagePreview: 'Theo Larsen: See you all on Saturday!',
          lastMessageAt: minutes(9),
        })
        .returning(),
    );
    await write(
      groupChat.id,
      shop,
      [
        ['in', 'Morning everyone! The stalls open at 8 on Saturday.', said(0)],
        ['in', 'We’re bringing the ceramics van, so we’ll need two parking spots.', said(2)],
        [
          'in',
          '@300000000000002 can you keep the corner stall for Maple & Pine?',
          said(0, { mentions: ['300000000000002@lid'] }),
        ],
        [
          'in',
          'Done, the corner is yours 👍',
          said(1, { reactions: { a: '🎉', b: '🎉', c: '❤️' } }),
        ],
        ['emma', 'Thank you both! We’ll arrive at 7 with the lamps and the candles.'],
        [
          'in',
          'Poll: What time do we set up?\n- 6:30\n- 7:00\n- 7:30',
          said(3, {
            special: {
              type: 'poll',
              question: 'What time do we set up?',
              options: ['6:30', '7:00', '7:30'],
              multiple: false,
            },
            votes: {
              me: { options: ['7:00'], at: new Date().toISOString() },
              '300000000000001@lid': { options: ['7:00'], at: new Date().toISOString() },
              '300000000000002@lid': { options: ['6:30'], at: new Date().toISOString() },
            },
          }),
        ],
        ['in', 'See you all on Saturday!', said(1)],
      ],
      9,
    );

    // ------------------------------------------------------------------ sales
    const pipeline = one(
      await tx
        .insert(schema.pipelines)
        .values({ workspaceId, name: 'Shop sales', isDefault: true })
        .returning(),
    );
    const stages = await tx
      .insert(schema.stages)
      .values(
        ['New', 'Qualified', 'Proposal', 'Negotiation'].map((name, position) => ({
          workspaceId,
          pipelineId: pipeline.id,
          name,
          position,
        })),
      )
      .returning();
    await tx
      .insert(schema.dealFields)
      .values([
        { workspaceId, key: 'room', label: 'Room', type: 'text', position: 0, showOnCreate: false },
      ]);
    for (const [i, [contact, title, valueCents, stage, by, close]] of DEALS.entries()) {
      const stageId = stages.find((s) => s.position === stage)?.id;
      if (!stageId) throw new Error('seed');
      await tx.insert(schema.deals).values({
        workspaceId,
        pipelineId: pipeline.id,
        stageId,
        contactId: contactOf(contact),
        conversationId: conversations[contact] ?? null,
        title,
        valueCents,
        ownerUserId: person(by).id,
        createdBy: person(by).id,
        position: i,
        expectedCloseOn: inDays(close),
      });
    }

    // what changed on a contact, for its page
    const sofia = contactOf('Sofia Marshall');
    await tx.insert(schema.auditLog).values(
      (
        [
          ['contact.create', {}, 40 * DAY],
          ['contact.tag_add', { tag: 'Returning' }, 12 * DAY],
          ['contact.tag_add', { tag: 'VIP' }, 2 * DAY],
        ] as const
      ).map(([action, detail, ago]) => ({
        workspaceId,
        actorUserId: person('emma').id,
        actorName: 'Emma Clarke',
        action,
        targetType: 'contact',
        targetId: sofia,
        detail,
        createdAt: minutes(ago),
      })),
    );

    // ------------------------------------------------------------------ two weeks of bots, for the reports
    const flows: Record<string, string> = {};
    for (const name of FLOWS) {
      flows[name] = one(
        await tx
          .insert(schema.botAgents)
          .values({
            workspaceId,
            name,
            // `setup.ts` gives each one its steps
            flow: { version: 2, start: 'hello', steps: { hello: { type: 'end', text: 'Hi!' } } },
          })
          .returning(),
      ).id;
    }
    const old = conversations['Mei Tanaka'] as string;
    const ENDS = [
      'end',
      'end',
      'end',
      'handoff',
      'end',
      'customer_asked',
      'end',
      'handoff',
      'idle',
    ];
    const runs: (typeof schema.botRuns.$inferInsert)[] = [];
    for (let day = 1; day <= 13; day++) {
      for (let n = 0; n < 9 + ((day * 5) % 8); n++) {
        const name = FLOWS[n % 6 === 5 ? 2 : n % 3 === 2 ? 1 : 0] as string;
        const at = minutes(day * DAY - n * 11);
        runs.push({
          workspaceId,
          conversationId: old,
          agentId: flows[name] as string,
          agentName: name,
          flowVersion: 1,
          state: { stepId: null, vars: {}, answers: [], retries: 0 },
          startedAt: at,
          endedAt: new Date(at.getTime() + 240_000),
          endReason: ENDS[(n + day) % ENDS.length] as string,
        });
      }
    }
    await tx.insert(schema.botRuns).values(runs);

    return {
      workspaceId,
      departments,
      tags,
      flows,
      contacts,
      conversations,
      lastStage: stages.find((s) => s.position === 3)?.id as string,
      group: groupChat.id,
    };
  });
  process.stdout.write(`${JSON.stringify(ids)}\n`);
} finally {
  await owner.close();
}
