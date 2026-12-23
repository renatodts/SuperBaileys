# ![SuperBaileys — Self-hosted inbox for your WhatsApp conversations. Personal, team or multiple workspaces](docs/assets/superbaileys.svg)

<p align="center">
  <a href="#project-status"><img alt="Status: beta" src="https://img.shields.io/badge/Status-Beta-b45309"></a>
  <a href="https://github.com/renatodts/SuperBaileys/actions/workflows/ci.yml?query=branch%3Amain"><img alt="CI status on main" src="https://github.com/renatodts/SuperBaileys/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE.md"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/License-Apache_2.0-17624e"></a>
  <a href="https://github.com/WhiskeySockets/Baileys"><img alt="Baileys 7.2.4" src="https://img.shields.io/badge/Baileys-7.2.4-225668"></a>
  <a href="docs/self-hosting.md"><img alt="Self-hosted with Docker Compose" src="https://img.shields.io/badge/Docker-Compose-2366a2?logo=docker&amp;logoColor=white"></a>
</p>

**SuperBaileys** is a self-hosted inbox for WhatsApp, made for **individuals, businesses and agencies**.
Link your numbers, reply to messages and keep contact details and sales opportunities alongside each conversation.

<a id="project-status"></a>

> [!WARNING]
> **SuperBaileys is in beta. Do not use it in production yet.**
>
> This is a new project under active development. You may find bugs, and a new version can change
> how something works. Until 1.0, updates may have [breaking changes](CHANGELOG.md).
> Try it with a test WhatsApp number and data you can afford to lose, and keep backups.
>
> It is an independent project, not affiliated with WhatsApp or Meta, and the connection is unofficial:
> your number can be banned. Read the [disclaimer](#disclaimer).
>
> Found a problem or have an idea? [Open an issue](https://github.com/renatodts/SuperBaileys/issues/new/choose).
> See [Support and feedback](#support-and-feedback).

[Self-host SuperBaileys](docs/self-hosting.md) · [User guide](docs/user-guide.md) · [Contribute](CONTRIBUTING.md) · [Get support](#support-and-feedback)

## Who it's for

- **Individuals** can manage their own chats and groups, keep private notes and find past conversations.
- **Businesses** can share a number across a team, see who owns each chat and track quotes through to a sale.
- **Agencies** can manage several clients from one inbox and choose who has access to each company's conversations and contacts.

## What it does

### Manage conversations

Reply with text, files or voice notes. Quote a message or mention someone in a group.
When you work with others, take a chat from the queue, leave a private note or pass it to a teammate.
A new direct message reopens a resolved chat.

![Inbox example showing a conversation with Mia Chen, a private note and a voice reply](docs/assets/inbox.svg)

### Track contacts and deals

Ava asks for a quote for 40 guests. Save the guest count on her contact, create a deal from the chat
and follow the proposal on your sales board, where you drag cards to set their order. You can customize the fields and stages to fit your work.

![Ava Lee requests a buffet quote for 40 guests. The Events tag and guest count are saved in Contacts, and the deal reaches Proposal in Sales.](docs/assets/workflow.svg)

### Automate the first few questions

Set up an optional bot to ask for details and hand the conversation to a person with a private summary.
You can also connect an AI agent to your knowledge base, give it access to selected tools, let it see
the photos customers send or enable voice note transcription. A flow can also look up or send data to your other systems, such as an online shop, and those
systems can start a flow through a webhook, for example when an order is paid.

![Example flow where a bot asks for an order number and passes the delivery question and order 482 to a person](docs/assets/handoff.svg)

## Get started

Follow the [Docker Compose guide](docs/self-hosting.md) to set up your inbox and link a test number
with a QR code. The setup page creates your first workspace and opens the inbox. You can start
on your own and invite teammates later.

- [Install a published version](docs/self-hosting.md#install-self-hosted), never the latest commit of `main`, and [update it](docs/self-hosting.md#update)
- [See what changed in each version](CHANGELOG.md)
- [Run the real-phone checklist](docs/self-hosting.md#go-live-check-with-a-real-phone)
- [Manage team access](docs/self-hosting.md#accounts-and-access)
- [Set up a custom domain with DNS and HTTPS](docs/self-hosting.md#agency-domain-white-label)
- [Configure bots](docs/user-guide.md#bots-and-ai-agents) and [AI providers](docs/user-guide.md#ai-providers-connections-and-ai-agents)

## GDPR and LGPD compliance

SuperBaileys has the features to comply with the GDPR (European Union) and the LGPD (Brazil):

- [Give a person a copy of their data](docs/user-guide.md#privacy), with messages and files, in an open format.
- [Erase a person](docs/user-guide.md#privacy) from contacts, conversations, groups, deals and files. The audit log stays, without who they were.
- [Choose how long data is kept](docs/user-guide.md#privacy); what is older is deleted every day.
- [Register each request](docs/user-guide.md#privacy) with the deadline of the law.
- [Keep a person out of AI](docs/user-guide.md#privacy), see which systems receive data and download a record of processing.
- [Delete a client's company](docs/self-hosting.md#erase-a-company-or-an-account) with everything in it when the contract ends.

[Privacy](docs/privacy.md) lists each article with its feature and its limits, with models of a
[processing agreement](docs/privacy/processing-agreement.md) and an [incident runbook](docs/privacy/incident-runbook.md) for your lawyer to check.
You host the software, so you answer for your own compliance: your legal basis, privacy notice, contracts and server.

## Support and feedback

[GitHub Issues](https://github.com/renatodts/SuperBaileys/issues) is the official channel for bugs, ideas and questions.
[Search the existing issues](https://github.com/renatodts/SuperBaileys/issues?q=is%3Aissue) first, then
[open a new one](https://github.com/renatodts/SuperBaileys/issues/new/choose) and pick the form that fits.
Leave out passwords, keys, phone numbers and customer messages.

**Found a security problem?** Do not open a public issue with the details. Follow the [security policy](SECURITY.md) to report it in private.

## Contributing

We welcome pull requests. See the [contribution guidelines](CONTRIBUTING.md) and the
[development guide](docs/development.md) for local setup and testing.

## License

SuperBaileys is licensed under the [Apache License 2.0](LICENSE.md). You can use, modify and
distribute it, including commercially.

When redistributing SuperBaileys, include a copy of the license. If you distribute a modified
version, mark the files you changed and retain the applicable notices. Include the attribution
from [NOTICE](NOTICE) in your distribution as described in Section 4 of the license.

> SuperBaileys · Copyright 2026 Renato de Matos and the SuperBaileys contributors
>
> Original project: [github.com/renatodts/SuperBaileys](https://github.com/renatodts/SuperBaileys)

## Disclaimer

> [!CAUTION]
> **SuperBaileys is an independent project.** It is not affiliated with, authorized, endorsed or
> sponsored by WhatsApp, Meta or any of their subsidiaries or affiliates. WhatsApp is a trademark of
> its owner. This project uses the name only to say which service it works with. The official WhatsApp
> website is [whatsapp.com](https://www.whatsapp.com/).
>
> **Your number can be restricted or banned.** SuperBaileys connects through
> [Baileys](https://github.com/WhiskeySockets/Baileys), an unofficial library for WhatsApp Web, and not through an
> official WhatsApp API. WhatsApp says that an account that uses unofficial apps
> [may be banned, temporarily or permanently](https://faq.whatsapp.com/1217634902127718). Do not link a number you cannot afford to lose.
>
> The maintainers do not condone any use that violates the
> [WhatsApp Terms of Service](https://www.whatsapp.com/legal/terms-of-service). You are responsible
> for how you use this software. Respect people's privacy and only contact people who have agreed
> to hear from you. Never use SuperBaileys for spam, stalking, or covert monitoring. We discourage
> bulk messaging and unsolicited automated messages.

See also the [Baileys disclaimer](https://github.com/WhiskeySockets/Baileys#disclaimer).

[Back to features](#what-it-does)
