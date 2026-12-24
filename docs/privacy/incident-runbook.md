# Incident runbook

What to do when personal data may have leaked, been lost or been changed: LGPD article 48, GDPR articles 33 and 34.

| Section                                 | What                          |
| --------------------------------------- | ----------------------------- |
| [Before it happens](#before-it-happens) | Names to have at hand         |
| [The deadlines](#the-deadlines)         | Who must be told, and by when |
| [First hours](#first-hours)             | Stop it and keep the proof    |
| [What was reached](#what-was-reached)   | Whose data and how bad        |
| [Tell](#tell)                           | What each notice says         |
| [Afterwards](#afterwards)               | The record and the repair     |

**This is a model, not legal advice. Have a lawyer check it, and fill in what is in `[brackets]`, before you need it.**

## Before it happens

| Who                                 | Name and contact                                                |
| ----------------------------------- | --------------------------------------------------------------- |
| Leads the response                  | [ ]                                                             |
| Has access to the server            | [ ]                                                             |
| Data protection officer             | [ ]                                                             |
| Lawyer                              | [ ]                                                             |
| Workspaces served, and their e-mail | the e-mail for requests that each one has in Settings → Privacy |

## The deadlines

| Law  | To the authority                                                                                                      | To the people                              |
| ---- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| LGPD | ANPD: 3 business days from knowing that personal data was affected, when the incident may cause relevant risk or harm | the same 3 business days                   |
| GDPR | the authority of the country: 72 hours from knowing, unless a risk to people is unlikely                              | without undue delay, when the risk is high |

The LGPD term is of Resolution CD/ANPD 15/2024, which doubles it for small processing agents. The **controller** gives these notices. A **processor** (who runs it for others) tells each workspace
it serves without undue delay, inside the hours its contract says. When something is still unknown, give the notice in time and complete it later.

Write down the time you came to know: every deadline counts from it.

## First hours

1. Note who found it, when and how. Do not delete anything: copy the logs of the server and of the containers first.
2. Stop the way in:

| What happened                               | Do                                                                                                                                                                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Somebody used a team member's account       | remove the access in **Settings → People**, or `accounts user password`, which also ends the sessions                                                                                                                                       |
| A phone or number was taken                 | unlink the number in **Numbers**, and the device on the phone                                                                                                                                                                               |
| A key of an AI provider or a store leaked   | make a new one at the provider, save it in the panel, cancel the old one                                                                                                                                                                    |
| A webhook address leaked                    | make a new address in the flow's trigger                                                                                                                                                                                                    |
| The server, a backup or `APP_SECRET` leaked | close the access to the server, change the passwords of the database, Redis and storage, and every key above. Changing `APP_SECRET` makes stored secrets unreadable: read [the install guide](../self-hosting.md#install-self-hosted) first |

3. Tell the lead and the lawyer.

## What was reached

- **Settings → Workspace → Audit**, and **Platform → Audit** for the whole installation, say what each account did: downloads of a person's data, exports of contacts, erasures, changes of access.
- Access logs of the reverse proxy say which addresses were opened, if you keep them. The software does not log who only read a conversation.
- Count the people and the workspaces, and list the kinds of data: messages, files, phones, documents.
- Judge the risk: health or money data, passwords in messages, minors, how easy it is to know who is who, and whether the data was encrypted and the key safe.

## Tell

Every notice says:

1. what happened and when, and when you came to know;
2. what data, and about how many people;
3. the likely consequences;
4. what you did and will do, and what the person can do, such as watch out for messages in the workspace's name;
5. who to ask, with the contact of the officer;
6. if it is late, why.

Write to the people in plain words, one by one, by a channel that was not affected. The ANPD and each European authority have a form on their site: `[link to yours]`.

## Afterwards

- Keep a record of every incident, also of those you did not have to notify: facts, effects, what was done and why no notice was given. The ANPD asks for at least 5 years.
- If you restored a backup, [erase again who was erased since](../privacy.md#what-the-software-does-not-reach).
- Repair the cause, and correct this runbook with what was missing.
