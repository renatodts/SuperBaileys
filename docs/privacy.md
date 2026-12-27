# Privacy: LGPD and GDPR

What SuperBaileys does for each duty of the two laws, what it cannot do, and what stays with who operates it.

| Section                                                               | What                                   |
| --------------------------------------------------------------------- | -------------------------------------- |
| [Who is who](#who-is-who)                                             | Controller, processor and the software |
| [Duties and features](#duties-and-features)                           | Each article, the feature and its code |
| [What the software does not reach](#what-the-software-does-not-reach) | Copies and texts that you must see to  |
| [Security](#security)                                                 | What protects the data                 |
| [Your part](#your-part)                                               | What to do before and while you use it |

The LGPD is Brazil's Law 13.709/2018 and the GDPR is Regulation (EU) 2016/679. This page describes software. It is not legal advice, a
certification or an audit, and installing SuperBaileys does not by itself make a company compliant.

## Who is who

| Role in the law                        | Usually                                                |
| -------------------------------------- | ------------------------------------------------------ |
| Controller                             | the company that talks to its customers                |
| Processor                              | who runs SuperBaileys for that company                 |
| Sub-processors, or other recipients    | hosting, AI providers, the online store, integrations  |
| Neither: they do not receive your data | the authors of SuperBaileys, when you host it yourself |

A company that runs its own installation is only the controller.

## Duties and features

| Duty                                    | LGPD             | GDPR            | Feature                                                                                              | Code                                                                               |
| --------------------------------------- | ---------------- | --------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Confirm, give access and a copy         | 18 I and II, 19  | 15              | **Download data** on the contact's page                                                              | `packages/db/src/person-data.ts`                                                   |
| Portability                             | 18 V             | 20              | the same ZIP: `data.json` and the files                                                              | `apps/api/src/person-zip.ts`                                                       |
| Correct                                 | 18 III           | 16              | the contact's page: name, phone and fields                                                           | `packages/db/src/contacts.ts`                                                      |
| Erase                                   | 16, 18 IV and VI | 17              | **Erase data** on the contact's page; old data does not come back by WhatsApp's history or the store | `packages/db/src/erasure.ts`                                                       |
| Say who received the data               | 18 VII, 18 §6    | 15, 19          | **Who receives data** in Settings, and in each copy                                                  | `packages/db/src/privacy-requests.ts`                                              |
| Stop a use that the person objects to   | 18 §2            | 18, 21          | **Don't send to AI** and **Don't use bot** on the contact                                            | `packages/db/src/ai-off.ts`                                                        |
| A person instead of an automatic answer | 20               | 22              | hand-off to the team, by word, by the flow or by the AI                                              | `packages/db/src/bot.ts`                                                           |
| Keep only while needed                  | 15, 16           | 5(1)(e)         | **How long to keep** in Settings, off until the company chooses                                      | `packages/db/src/retention.ts`                                                     |
| Answer in time                          | 19 II (15 days)  | 12(3) (1 month) | **Requests** in Settings, with the deadline of the company's law                                     | `packages/db/src/privacy-requests.ts`                                              |
| Record of processing                    | 37               | 30              | **Download record** in Settings, with the gaps for you to fill in                                    | `apps/web/lib/privacy.ts`                                                          |
| Account for what was done               | 6 X              | 5(2)            | the audit log; after an erasure it keeps the action, the date and who did it, without the contact    | `packages/db/migrations/`, function `anonymize_audit`                              |
| Security, by design                     | 46               | 25, 32          | see [Security](#security)                                                                            | `docs/architecture.md`                                                             |
| End of the contract                     | 16, 39           | 28(3)(g)        | the operator's command that erases a workspace; per person, the copy                                 | [Erase a workspace or an account](self-hosting.md#erase-a-workspace-or-an-account) |
| Contract with the processor             | 39               | 28(3)           | a [model](privacy/processing-agreement.md)                                                           |                                                                                    |
| Incident notice                         | 48               | 33, 34          | a [runbook](privacy/incident-runbook.md)                                                             |                                                                                    |

How to use each feature is in the [user guide](user-guide.md#privacy).

## What the software does not reach

**Copies elsewhere**

- **WhatsApp** keeps messages on the phones and on its side; an erasure here, or removing a number, deletes nothing there.
- **AI providers** receive what the agents read: the conversation, the summary the AI makes when a bot with "Continuous service" closes one (an internal note, erased with the conversation), contact fields the agent may see, photos when "Read images" is on,
  and voice notes when transcription is on. With the knowledge base search by AI on, its provider receives the documents and what the agent looks up. How long they keep it is in your contract with them.
- **The online store and integrations** keep what they received. The store is told that the contact is gone; other systems are not.
- **Backups** still have who was erased, and the numbers removed with their conversations, until they expire. After restoring one, erase again who was erased since it was made: the audit log and
  the requests of the newer database say when, so export them before you restore if you can.
- **Copies and files your team downloaded** are on their computers.

**What stays here after an erasure**

- Orders of the online store, without the buyer, and the audit log, without the contact.
- Keyed hashes of the person's WhatsApp ids, phone and e-mails, which keep the old data from coming back. They are made with `APP_SECRET`:
  after you change it, the history of WhatsApp or the store can bring back who was erased before.
- The person's name or phone where somebody typed them in a note about another contact, a quick reply, a document of the knowledge base or a flow.
- Encrypted session keys of WhatsApp, which the number needs. They go when the number is unlinked.
- Messages under a second WhatsApp id that nothing ever linked to the contact. Erase that contact too, if it shows up.

**What the time to keep does not delete**

- Contacts that have a deal or an order, whatever their age, and the deals and orders themselves.
- Contacts with "Don't send to AI" or "Don't use bot" on, so that the choice still counts when they write again. Erase them by hand if they should go.
- Groups: the messages go, the group and its members stay.
- The quoted line of an old message, inside a newer reply.
- The names of colleagues, in signed messages and in the audit log.

**"Don't send to AI"** stops agents, filling of fields and transcription from then on. What a provider already received stays with it. Integrations
of a flow still run, and a "Deal" step makes the deal without what the AI would fill: use "Don't use bot" to stop the flow. In a group, a person who is out of the AI may still be quoted by others.

## Security

- Each workspace's rows are separated in the database itself (row-level security), and access follows roles. See the [data model](architecture.md#data-model).
- Passwords are stored as scrypt hashes; provider keys, store secrets and WhatsApp sessions are encrypted with keys derived from `APP_SECRET`.
- Technical logs hold ids and counts, never the text of messages.
- The panel uses two cookies, for the session and for the language, and keeps a few choices of the screen in the browser. None follows anybody,
  and there is no analytics or advertising.
- Messages, contacts and files are **not** encrypted by SuperBaileys at rest: encrypt the disk and the bucket where you host. Serve the panel
  over HTTPS.

## Your part

1. Decide the legal basis and write it, the controller and the e-mail for requests in **Settings → Privacy**.
2. Publish a privacy notice (LGPD 9, GDPR 13 and 14) that names WhatsApp, the AI providers and the others of **Who receives data**. Say that
   a bot or an AI answers.
3. Name a data protection officer when the law asks for one (LGPD 41, GDPR 37).
4. Sign contracts: with the companies you run it for, if any, with your hosting and with each AI provider. Check the country of each one and what
   allows the transfer (LGPD 33, GDPR 44 to 49).
5. Choose how long to keep data, also in backups and in the logs of your server.
6. Assess the impact when the use is of high risk, such as health data or minors (LGPD 38, GDPR 35). SuperBaileys has no field that marks sensitive data.
7. Confirm who is asking before you give or erase data, and answer inside the deadline.
8. Have the [incident runbook](privacy/incident-runbook.md) filled in before you need it.
9. Keep the installation up to date and access only for who works there.
