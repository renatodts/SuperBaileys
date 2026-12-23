import { randomUUID } from 'node:crypto';
// Seeds the e2e database (10-chat-voice-deals criterion 16). Run by run.mjs after the api has
// migrated; prints the ids the tests need as one JSON line. Fictitious data only: the number has
// no WhatsApp session and nothing here talks to WhatsApp (criterion 16b).
import { createDb, hashPassword, schema, withSystem } from '@superbaileys/db';
import {
  E2E_EMAIL,
  E2E_FIRST_TIME_EMAIL,
  E2E_MASTER_EMAIL,
  E2E_NEW_MASTER_EMAIL,
  E2E_PASSWORD,
  E2E_SUPER_EMAIL,
  FIELD_LABELS,
} from './fixtures.js';

const url = process.env.DATABASE_OWNER_URL;
if (!url) throw new Error('DATABASE_OWNER_URL is required');

const owner = createDb(url, { max: 2 });
try {
  const hash = await hashPassword(E2E_PASSWORD);
  // who already knows the panel: no welcome over the screens of the other tests (AD-117)
  const seen = new Date().toISOString();
  const onboarding = { tour: seen, steps: seen };
  const ids = await withSystem(owner.db, async (tx) => {
    const [agency] = await tx
      .insert(schema.agencies)
      // a set-up install: the default agency and company (45-default-org)
      .values({ name: 'Agência E2E', slug: 'e2e', isDefault: true })
      .returning();
    if (!agency) throw new Error('seed');
    const [main, other] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: agency.id, name: 'Romantize', isDefault: true },
        { agencyId: agency.id, name: 'Outra Empresa' },
      ])
      .returning();
    if (!main || !other) throw new Error('seed');
    const [ana] = await tx
      .insert(schema.users)
      .values({ name: 'Ana', email: E2E_EMAIL, passwordHash: hash, onboarding })
      .returning();
    if (!ana) throw new Error('seed');
    const [mara] = await tx
      .insert(schema.users)
      .values({ name: 'Mara', email: E2E_MASTER_EMAIL, passwordHash: hash, onboarding })
      .returning();
    if (!mara) throw new Error('seed');
    await tx.insert(schema.users).values({
      name: 'Sara',
      email: E2E_SUPER_EMAIL,
      passwordHash: hash,
      onboarding,
      isSuperAdmin: true,
    });
    await tx.insert(schema.agencyMembers).values({ agencyId: agency.id, userId: mara.id });
    // an agency just created, with a master and no company
    const [empty] = await tx
      .insert(schema.agencies)
      .values({ name: 'Agência Nova', slug: 'e2e-nova' })
      .returning();
    const [nina] = await tx
      .insert(schema.users)
      .values({ name: 'Nina', email: E2E_NEW_MASTER_EMAIL, passwordHash: hash, onboarding })
      .returning();
    if (!empty || !nina) throw new Error('seed');
    await tx.insert(schema.agencyMembers).values({ agencyId: empty.id, userId: nina.id });
    const [first] = await tx
      .insert(schema.agencies)
      .values({ name: 'Agência Estreia', slug: 'e2e-estreia' })
      .returning();
    const [duda] = await tx
      .insert(schema.users)
      .values({ name: 'Duda', email: E2E_FIRST_TIME_EMAIL, passwordHash: hash })
      .returning();
    if (!first || !duda) throw new Error('seed');
    await tx.insert(schema.agencyMembers).values({ agencyId: first.id, userId: duda.id });
    await tx
      .insert(schema.companies)
      .values({ agencyId: first.id, name: 'Estreia', isDefault: true });
    await tx.insert(schema.companyMembers).values([
      { agencyId: agency.id, companyId: main.id, userId: ana.id, role: 'admin' },
      { agencyId: agency.id, companyId: other.id, userId: ana.id, role: 'admin' },
    ]);
    const [number] = await tx
      .insert(schema.waNumbers)
      // connected, so older history can be requested (26-history-sync); no gateway runs here
      // 28-history-progress: its counters hold the one synced message seeded below
      .values({
        agencyId: agency.id,
        companyId: main.id,
        label: 'Loja',
        // running, so a conversation can be started from a contact (61-crm-tools)
        // with a heartbeat that never gets old: no gateway runs here to renew it
        desiredState: 'running',
        lastSeenAt: new Date(Date.now() + 24 * 3_600_000),
        status: 'connected',
        historyMessages: 1,
        historyConversations: 1,
      })
      .returning();
    if (!number) throw new Error('seed');
    const labels = FIELD_LABELS;
    await tx.insert(schema.customFields).values(
      labels.map((label, i) => ({
        agencyId: agency.id,
        companyId: main.id,
        key: `campo_${i + 1}`,
        label,
        type: 'text' as const,
        position: i,
      })),
    );
    const [contact] = await tx
      .insert(schema.contacts)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        name: 'Renato Cliente',
        phone: '5548936183255',
        jid: '5548936183255@s.whatsapp.net',
        customFields: { campo_1: 'Baunilha', campo_7: 'Florianópolis' },
      })
      .returning();
    if (!contact) throw new Error('seed');
    const [conversation] = await tx
      .insert(schema.conversations)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        waNumberId: number.id,
        contactId: contact.id,
        status: 'open',
        ownerType: 'user',
        ownerUserId: ana.id,
        lastMessagePreview: 'Oi, quero um orçamento',
      })
      .returning();
    if (!conversation) throw new Error('seed');
    await tx.insert(schema.messages).values({
      agencyId: agency.id,
      companyId: main.id,
      conversationId: conversation.id,
      waNumberId: number.id,
      waMessageId: 'E2E-IN-1',
      direction: 'in',
      authorType: 'contact',
      kind: 'text',
      text: 'Oi, quero um orçamento',
      waTimestamp: new Date(),
    });
    // 17-chat-focus-keys: a second, older conversation for Alt+↓ / Alt+↑ (criterion 13)
    const [contact2] = await tx
      .insert(schema.contacts)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        name: 'Bia Cliente',
        phone: '5548936180002',
        jid: '5548936180002@s.whatsapp.net',
      })
      .returning();
    if (!contact2) throw new Error('seed');
    const [conversation2] = await tx
      .insert(schema.conversations)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        waNumberId: number.id,
        contactId: contact2.id,
        status: 'open',
        ownerType: 'user',
        ownerUserId: ana.id,
        lastMessagePreview: 'Bom dia',
        lastMessageAt: new Date(Date.now() - 3_600_000),
      })
      .returning();
    if (!conversation2) throw new Error('seed');
    // 34-ai-extra-tools criterion 5: a note an AI agent wrote, signed with the agent and the flow
    await tx.insert(schema.messages).values({
      agencyId: agency.id,
      companyId: main.id,
      conversationId: conversation2.id,
      waNumberId: number.id,
      direction: 'internal',
      authorType: 'bot',
      kind: 'note',
      text: 'Cliente quer trocar o aroma do pedido.',
      payload: { aiNote: true, aiAgentName: 'Vendas IA', flowName: 'Atendimento', turn: 1 },
    });
    // 24-wa-groups: a resolved group with three participants and one message from Ana.
    const [group] = await tx
      .insert(schema.waGroups)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        waNumberId: number.id,
        jid: '120363000000000001@g.us',
        subject: 'Clientes VIP',
        description: 'Avisos da loja',
        size: 3,
        metadataAt: new Date(),
      })
      .returning();
    if (!group) throw new Error('seed');
    await tx.insert(schema.waGroupParticipants).values([
      {
        agencyId: agency.id,
        companyId: main.id,
        groupId: group.id,
        jid: '111111111111111@lid',
        name: 'Ana do grupo',
        admin: 'admin' as const,
      },
      {
        agencyId: agency.id,
        companyId: main.id,
        groupId: group.id,
        jid: '222222222222222@lid',
        name: 'Beto Silva',
        admin: 'member' as const,
      },
      {
        agencyId: agency.id,
        companyId: main.id,
        groupId: group.id,
        jid: '5548999990000@s.whatsapp.net',
        admin: 'admin' as const,
      },
    ]);
    const [groupConversation] = await tx
      .insert(schema.conversations)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        waNumberId: number.id,
        groupId: group.id,
        status: 'resolved',
        ownerType: 'none',
        lastMessagePreview: 'Ana do grupo: Alguém sabe o horário?',
        lastMessageAt: new Date(Date.now() - 7_200_000),
      })
      .returning();
    if (!groupConversation) throw new Error('seed');
    await tx.insert(schema.messages).values({
      agencyId: agency.id,
      companyId: main.id,
      conversationId: groupConversation.id,
      waNumberId: number.id,
      waMessageId: 'E2E-GROUP-1',
      direction: 'in',
      authorType: 'contact',
      kind: 'text',
      text: 'Alguém sabe o horário?',
      payload: { sender: { jid: '111111111111111@lid', pushName: 'Ana do grupo' } },
      waTimestamp: new Date(Date.now() - 7_200_000),
    });
    await tx.insert(schema.messages).values({
      agencyId: agency.id,
      companyId: main.id,
      conversationId: groupConversation.id,
      waNumberId: number.id,
      waMessageId: 'E2E-GROUP-2',
      direction: 'in',
      authorType: 'contact',
      kind: 'text',
      text: '@222222222222222 você vem?',
      payload: {
        sender: { jid: '111111111111111@lid', pushName: 'Ana do grupo' },
        mentions: ['222222222222222@lid'],
      },
      waTimestamp: new Date(Date.now() - 7_100_000),
    });
    // 26-history-sync: a resolved chat synced from history, three days old, one message.
    const [contact3] = await tx
      .insert(schema.contacts)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        name: 'Caio Histórico',
        phone: '5548936180003',
        jid: '5548936180003@s.whatsapp.net',
      })
      .returning();
    if (!contact3) throw new Error('seed');
    const threeDays = new Date(Date.now() - 3 * 86_400_000);
    const [conversation3] = await tx
      .insert(schema.conversations)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        waNumberId: number.id,
        contactId: contact3.id,
        status: 'resolved',
        ownerType: 'none',
        lastMessagePreview: 'Obrigado pelo atendimento',
        lastMessageAt: threeDays,
      })
      .returning();
    if (!conversation3) throw new Error('seed');
    await tx.insert(schema.messages).values({
      agencyId: agency.id,
      companyId: main.id,
      conversationId: conversation3.id,
      waNumberId: number.id,
      waMessageId: 'E2E-HIST-1',
      direction: 'in',
      authorType: 'contact',
      kind: 'text',
      text: 'Obrigado pelo atendimento',
      payload: { history: true },
      waTimestamp: threeDays,
      createdAt: threeDays,
    });
    // 27-audio-transcription: received audios, one transcribed, one failed, one without a transcript.
    // 43-bot-typing criterion 14: planned bot replies, waiting and typing, and one the bot stopped
    const [contact6] = await tx
      .insert(schema.contacts)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        name: 'Edu Simulado',
        phone: '5548936180006',
        jid: '5548936180006@s.whatsapp.net',
      })
      .returning();
    if (!contact6) throw new Error('seed');
    const [conversation6] = await tx
      .insert(schema.conversations)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        waNumberId: number.id,
        contactId: contact6.id,
        // resolved and old, so it stays out of the lists other specs walk with Alt+arrows
        status: 'resolved',
        ownerType: 'none',
        lastMessagePreview: 'Qual o seu nome?',
        lastMessageAt: new Date(Date.now() - 2 * 86_400_000),
      })
      .returning();
    if (!conversation6) throw new Error('seed');
    const later = (ms: number) => new Date(Date.now() + ms).toISOString();
    const planned = (n: number, text: string, botSay: Record<string, unknown>, extra = {}) => ({
      agencyId: agency.id,
      companyId: main.id,
      conversationId: conversation6.id,
      waNumberId: number.id,
      clientMessageId: randomUUID(),
      direction: 'out' as const,
      authorType: 'bot' as const,
      kind: 'text',
      text,
      status: 'pending' as const,
      payload: { botSay: { plannedAt: later(0), turnId: `e2e-${n}`, ...botSay } },
      createdAt: new Date(Date.now() - 60_000 + n * 1000),
      ...extra,
    });
    await tx.insert(schema.messages).values([
      {
        agencyId: agency.id,
        companyId: main.id,
        conversationId: conversation6.id,
        waNumberId: number.id,
        waMessageId: 'E2E-SIM-IN',
        direction: 'in' as const,
        authorType: 'contact' as const,
        kind: 'text',
        text: 'Oi!',
        createdAt: new Date(Date.now() - 61_000),
      },
      planned(
        1,
        'Mensagem que o bot não enviou',
        { typingAt: later(-30_000), dueAt: later(-20_000) },
        {
          status: 'failed' as const,
          failureReason: 'bot_cancelled',
        },
      ),
      // 56-bot-reevaluate: a planned AI reply struck because the customer wrote first
      planned(
        4,
        'Resposta que o bot repensou',
        { typingAt: later(-25_000), dueAt: later(-15_000) },
        { status: 'failed' as const, failureReason: 'bot_reevaluated' },
      ),
      planned(2, 'Olá! Tudo bem?', { typingAt: later(-60_000), dueAt: later(3 * 3_600_000) }),
      planned(3, 'Qual o seu nome?', {
        typingAt: later(3 * 3_600_000),
        dueAt: later(3 * 3_600_000 + 2_000),
      }),
    ]);
    const [contact4] = await tx
      .insert(schema.contacts)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        name: 'Dani Áudio',
        phone: '5548936180004',
        jid: '5548936180004@s.whatsapp.net',
      })
      .returning();
    if (!contact4) throw new Error('seed');
    const hourAgo = new Date(Date.now() - 3_600_000);
    const [conversation4] = await tx
      .insert(schema.conversations)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        waNumberId: number.id,
        contactId: contact4.id,
        status: 'resolved',
        ownerType: 'none',
        lastMessagePreview: '[Áudio 0:09]',
        lastMessageAt: hourAgo,
      })
      .returning();
    if (!conversation4) throw new Error('seed');
    const audio = (n: number, transcript?: Record<string, unknown>) => ({
      agencyId: agency.id,
      companyId: main.id,
      conversationId: conversation4.id,
      waNumberId: number.id,
      waMessageId: `E2E-AUDIO-${n}`,
      direction: 'in' as const,
      authorType: 'contact' as const,
      kind: 'audio',
      payload: {
        media: {
          status: 'stored',
          key: `e2e/audio-${n}.ogg`,
          mimetype: 'audio/ogg; codecs=opus',
          seconds: 9,
          ptt: true,
          size: 9000,
        },
        ...(transcript ? { transcript } : {}),
      },
      waTimestamp: new Date(hourAgo.getTime() + n * 1000),
      createdAt: new Date(hourAgo.getTime() + n * 1000),
    });
    await tx.insert(schema.messages).values([
      audio(1, {
        status: 'done',
        text: 'Oi, queria saber se vocês entregam no sábado de manhã.',
        attempt: '00000000-0000-4000-8000-000000000001',
        at: hourAgo.toISOString(),
      }),
      audio(2, {
        status: 'failed',
        reason: 'unsupported_format',
        attempt: '00000000-0000-4000-8000-000000000002',
        at: hourAgo.toISOString(),
      }),
      audio(3),
      // short lines that pass the 6-line clamp (review finding 1)
      audio(4, {
        status: 'done',
        text: 'Lista:\nbolo\ndocinhos\nsalgados\nrefrigerante\nvelas\nbalões\nfim da lista',
        attempt: '00000000-0000-4000-8000-000000000004',
        at: hourAgo.toISOString(),
      }),
    ]);
    // 32-chat-deals-ids: a buyer with more deals than one page (the test creates them).
    const [contact5] = await tx
      .insert(schema.contacts)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        name: 'Eva Atacado',
        phone: '5548936180005',
        jid: '5548936180005@s.whatsapp.net',
      })
      .returning();
    if (!contact5) throw new Error('seed');
    const [conversation5] = await tx
      .insert(schema.conversations)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        waNumberId: number.id,
        contactId: contact5.id,
        status: 'resolved',
        ownerType: 'none',
        lastMessagePreview: 'Quero repetir o pedido',
        lastMessageAt: new Date(Date.now() - 5 * 86_400_000),
      })
      .returning();
    if (!conversation5) throw new Error('seed');
    // 33-bot-fixes-reports: ended bot runs of two flows, yesterday, for Bots › Reports
    const [triage, sales] = await tx
      .insert(schema.botAgents)
      .values([
        { agencyId: agency.id, companyId: main.id, name: 'Triagem', flow: {}, flowVersion: 1 },
        { agencyId: agency.id, companyId: main.id, name: 'Vendas', flow: {}, flowVersion: 1 },
      ])
      .returning();
    if (!triage || !sales) throw new Error('seed');
    const day = Date.now() - 86_400_000;
    const ended: [string, string, string, string | null][] = [
      [triage.id, 'Triagem', 'end', null],
      [triage.id, 'Triagem', 'end', null],
      [triage.id, 'Triagem', 'handoff', null],
      [triage.id, 'Triagem', 'customer_asked', null],
      [triage.id, 'Triagem', 'idle', null],
      [triage.id, 'Triagem', 'human', null],
      [triage.id, 'Triagem', 'end', sales.id],
      [sales.id, 'Vendas', 'limit', null],
    ];
    await tx.insert(schema.botRuns).values(
      ended.map(([agentId, agentName, endReason, flowId], i) => ({
        agencyId: agency.id,
        companyId: main.id,
        conversationId: conversation5.id,
        agentId,
        agentName,
        flowVersion: 1,
        state: { stepId: null, vars: {}, answers: [], retries: 0, ...(flowId ? { flowId } : {}) },
        startedAt: new Date(day + i * 60_000),
        endedAt: new Date(day + i * 60_000 + 30_000),
        endReason,
      })),
    );
    // 60-contact-merge: one customer as two contacts, for each viewport. Three days old, so the
    // list order of the other specs stays.
    const twins: Record<string, { contactA: string; contactB: string; conversationA: string }> = {};
    for (const [i, project] of ['desktop', 'phone'].entries()) {
      const name = `Clara Repetida ${project}`;
      const phone = `554893618110${i}`;
      const pair = await tx
        .insert(schema.contacts)
        .values([
          { agencyId: agency.id, companyId: main.id, name, lid: `90000${i}@lid` },
          {
            agencyId: agency.id,
            companyId: main.id,
            name,
            phone,
            jid: `${phone}@s.whatsapp.net`,
            customFields: { campo_7: 'Joinville' },
          },
        ])
        .returning();
      const at = new Date(Date.now() - 3 * 24 * 3_600_000 - i * 60_000);
      const chats = await tx
        .insert(schema.conversations)
        .values(
          pair.map((c) => ({
            agencyId: agency.id,
            companyId: main.id,
            waNumberId: number.id,
            contactId: c.id,
            status: 'open' as const,
            ownerType: 'user' as const,
            ownerUserId: ana.id,
            lastMessagePreview: 'Oi',
            lastMessageAt: at,
          })),
        )
        .returning();
      await tx.insert(schema.messages).values(
        chats.map((c, k) => ({
          agencyId: agency.id,
          companyId: main.id,
          conversationId: c.id,
          waNumberId: number.id,
          waMessageId: `E2E-TWIN-${project}-${k}`,
          direction: 'in' as const,
          authorType: 'contact' as const,
          kind: 'text' as const,
          text: k === 0 ? 'Mensagem pelo id' : 'Mensagem pelo telefone',
          waTimestamp: at,
          createdAt: new Date(at.getTime() + k * 1000),
        })),
      );
      twins[project] = {
        contactA: pair[0]?.id as string,
        contactB: pair[1]?.id as string,
        conversationA: chats[0]?.id as string,
      };
    }
    // 61-crm-tools: a contact on WhatsApp with a photo and no conversation, for each viewport
    const starts: Record<string, string> = {};
    for (const [i, project] of ['desktop', 'phone'].entries()) {
      const phone = `554893618120${i}`;
      const [c] = await tx
        .insert(schema.contacts)
        .values({
          agencyId: agency.id,
          companyId: main.id,
          name: `Elisa Pronta ${project}`,
          phone,
          jid: `${phone}@s.whatsapp.net`,
          // nobody talked to it yet, so the test can delete it with its conversation
          waIdAsked: true,
          photoKey: 'e2e',
          photoCheckedAt: new Date(),
        })
        .returning();
      starts[project] = c?.id as string;
    }
    // 70-store-sale-link: who gets a purchase link, apart from the ones above that a spec deletes
    const buyers: Record<string, string> = {};
    for (const [i, project] of ['desktop', 'phone'].entries()) {
      const phone = `554893618130${i}`;
      const [c] = await tx
        .insert(schema.contacts)
        .values({
          agencyId: agency.id,
          companyId: main.id,
          name: `Bruna Compra ${project}`,
          phone,
          jid: `${phone}@s.whatsapp.net`,
          waIdAsked: true,
        })
        .returning();
      buyers[project] = c?.id as string;
    }
    // 64-tag-suggestions: a suggested tag, a second one to discard and two similar tags, for each
    // viewport. The spec deletes the tags it leaves.
    const suggestions: Record<string, string> = {};
    for (const [i, project] of ['desktop', 'phone'].entries()) {
      const tenant = { agencyId: agency.id, companyId: main.id };
      const people = await tx
        .insert(schema.contacts)
        .values(
          ['Gil', 'Hugo'].map((name, k) => ({
            ...tenant,
            name: `${name} Sugerido ${project}`,
            phone: `55489361814${i}${k}`,
          })),
        )
        .returning();
      const names = await tx
        .insert(schema.tagSuggestions)
        .values(
          ['Quer atacado', 'Assunto passageiro'].map((name) => ({
            ...tenant,
            name: `${name} ${project}`,
            nameKey: `${name} ${project}`,
          })),
        )
        .returning();
      await tx
        .insert(schema.tagSuggestionContacts)
        .values(
          names.flatMap((n) =>
            people.map((c) => ({ ...tenant, suggestionId: n.id, contactId: c.id })),
          ),
        );
      const alike = await tx
        .insert(schema.tags)
        .values(
          ['Fidelidade', 'Cliente fidelidade'].map((name) => ({
            ...tenant,
            name: `${name} ${project}`,
            color: 'teal',
          })),
        )
        .returning();
      await tx
        .insert(schema.contactTags)
        .values(alike.map((t, k) => ({ ...tenant, tagId: t.id, contactId: people[k]?.id ?? '' })));
      const [tagA = '', tagB = ''] = alike.map((t) => t.id).sort();
      await tx
        .insert(schema.tagMergeSuggestions)
        .values({ ...tenant, tagA, tagB, reason: 'words' });
      suggestions[project] = people[0]?.id as string;
    }
    // 62-special-messages: menus, codes, a contact card and polls, four days old for the same reason
    const [contact7] = await tx
      .insert(schema.contacts)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        name: 'Loja dos Cartões',
        phone: '554893618130',
        jid: '554893618130@s.whatsapp.net',
      })
      .returning();
    if (!contact7) throw new Error('seed');
    const specialAt = Date.now() - 4 * 24 * 3_600_000;
    const [conversation7] = await tx
      .insert(schema.conversations)
      .values({
        agencyId: agency.id,
        companyId: main.id,
        waNumberId: number.id,
        contactId: contact7.id,
        status: 'open',
        ownerType: 'user',
        ownerUserId: ana.id,
        lastMessagePreview: '[Veja no celular]',
        lastMessageAt: new Date(specialAt + 60_000),
      })
      .returning();
    if (!conversation7) throw new Error('seed');
    const specials: {
      kind: 'text' | 'contact' | 'other';
      text: string | null;
      payload: Record<string, unknown>;
    }[] = [
      {
        kind: 'text',
        text: 'Pedido 123\nComo quer seguir?\nEquipe da loja\nFalar com vendas\nVer o pedido: https://loja.example/pedido/123\nPerigo: javascript:alert(1)',
        payload: {
          special: {
            type: 'menu',
            title: 'Pedido 123',
            body: 'Como quer seguir?',
            footer: 'Equipe da loja',
            actions: [
              { type: 'reply', text: 'Falar com vendas' },
              { type: 'url', text: 'Ver o pedido', value: 'https://loja.example/pedido/123' },
              { type: 'url', text: 'Perigo', value: 'javascript:alert(1)' },
            ],
          },
        },
      },
      {
        kind: 'text',
        text: 'Seu código de acesso é 482913\nCopiar código: 482913',
        payload: {
          special: {
            type: 'menu',
            body: 'Seu código de acesso é 482913',
            actions: [{ type: 'copy', text: 'Copiar código', value: '482913' }],
          },
        },
      },
      {
        kind: 'text',
        text: 'Escolha um horário\nManhã\n- 9h\n- 10h',
        payload: {
          special: {
            type: 'menu',
            body: 'Escolha um horário',
            menuLabel: 'Ver horários',
            sections: [
              {
                title: 'Manhã',
                rows: [{ title: '9h', description: 'Com a Bia' }, { title: '10h' }],
              },
            ],
          },
        },
      },
      {
        kind: 'contact',
        text: 'Bia Entregas: +55 48 99999-0001',
        payload: {
          special: {
            type: 'contacts',
            contacts: [{ name: 'Bia Entregas', phones: ['+55 48 99999-0001'] }],
          },
        },
      },
      {
        kind: 'text',
        text: 'Enquete: Qual dia é melhor?\n- Segunda\n- Terça',
        payload: {
          special: {
            type: 'poll',
            question: 'Qual dia é melhor?',
            options: ['Segunda', 'Terça'],
            multiple: false,
          },
          votes: {
            me: { options: ['Terça'], at: new Date(specialAt).toISOString() },
            contact: { options: ['Terça'], at: new Date(specialAt).toISOString() },
          },
        },
      },
      { kind: 'other', text: null, payload: { special: { type: 'phone_only' } } },
    ];
    await tx.insert(schema.messages).values(
      specials.map((m, i) => ({
        agencyId: agency.id,
        companyId: main.id,
        conversationId: conversation7.id,
        waNumberId: number.id,
        waMessageId: `E2E-SPECIAL-${i}`,
        direction: 'in' as const,
        authorType: 'contact' as const,
        ...m,
        waTimestamp: new Date(specialAt + i * 1000),
        createdAt: new Date(specialAt + i * 1000),
      })),
    );
    return {
      starts,
      buyers,
      twins,
      suggestions,
      specialConversationId: conversation7.id,
      manyDealsContactId: contact5.id,
      manyDealsConversationId: conversation5.id,
      audioConversationId: conversation4.id,
      simulatedConversationId: conversation6.id,
      historyConversationId: conversation3.id,
      secondConversationId: conversation2.id,
      groupConversationId: groupConversation.id,
      companyId: main.id,
      otherCompanyId: other.id,
      contactId: contact.id,
      conversationId: conversation.id,
    };
  });
  process.stdout.write(`${JSON.stringify(ids)}\n`);
} finally {
  await owner.close();
}
