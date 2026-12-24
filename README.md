# ![SuperBaileys — Self-hosted inbox for your WhatsApp conversations. On your own or in shared workspaces](docs/assets/superbaileys.svg)

<p align="center">
  <a href="#project-status"><img alt="Status: beta" src="https://img.shields.io/badge/Status-Beta-b45309"></a>
  <a href="https://github.com/renatodts/SuperBaileys/actions/workflows/ci.yml?query=branch%3Amain"><img alt="CI status on main" src="https://github.com/renatodts/SuperBaileys/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE.md"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/License-Apache_2.0-17624e"></a>
  <a href="https://github.com/WhiskeySockets/Baileys"><img alt="Baileys 7.2.4" src="https://img.shields.io/badge/Baileys-7.2.4-225668"></a>
  <a href="docs/self-hosting.md"><img alt="Self-hosted with Docker Compose" src="https://img.shields.io/badge/Docker-Compose-2366a2?logo=docker&amp;logoColor=white"></a>
</p>

**SuperBaileys** is a self-hosted inbox for your WhatsApp conversations.
Link your numbers, reply to messages and keep contact details and sales opportunities alongside each conversation.

<a id="project-status"></a>

> [!WARNING]
> **SuperBaileys is in beta. Do not use it in production yet.**
>
> This is a new project under active development. You may find bugs, and a new version can change
> how something works. Until 1.0, updates may have [breaking changes](CHANGELOG.md).
> Try it with test data first, and keep backups.
>
> Found a problem or have an idea? [Open an issue](https://github.com/renatodts/SuperBaileys/issues/new/choose).
> See [Support and feedback](#support-and-feedback).

![The inbox: conversations on the left, the chat with Sofia Marshall in the middle and, on the right, the deal closed with her, with its products and the purchase link](docs/assets/screenshots/hero.webp)

[Screenshots](docs/screenshots.md) · [Self-host SuperBaileys](docs/self-hosting.md) · [User guide](docs/user-guide.md) · [Contribute](CONTRIBUTING.md) · [Get support](#support-and-feedback)

## Ways to use it

- **Personal**: manage your own chats and groups, keep private notes and find past conversations.
- **Workspaces**: share a WhatsApp number with your team, see who owns each chat and follow deals together. Add more workspaces to
  keep groups of conversations and contacts apart, and choose who has access to each.

## What it does

### Manage conversations

Reply with text, files or voice notes. Quote a message or mention someone in a group.
When you work with others, take a chat from the queue, leave a private note or pass it to a teammate.
A new direct message reopens a resolved chat.

The inbox works the same on a phone.

![Three phone screens: the list of conversations, a chat, and the deal of that customer](docs/assets/screenshots/phone.webp)

### Track contacts and deals

Create a deal from the chat and follow it on your sales board, where you drag cards from stage to stage and set their order.
You can customize the stages and fields to fit your work.

![The sales board with four stages, New, Qualified, Proposal and Negotiation, each with its deals and their total](docs/assets/screenshots/board.webp)

Each contact keeps its own details, tags, deals and purchases on one page.

![The page of the contact Sofia Marshall with fields, tags, a deal and an order of the online store](docs/assets/screenshots/contact.webp)

### Sell from your online store

[Connect an online store](docs/user-guide.md#products-of-your-online-store) to pick its products, with photo, price and stock, inside the conversation.
A won deal becomes a purchase link that you send in the chat, and the order comes back with its payment and delivery.

![A won deal with two products of the online store, a discount, and the purchase link ready to send on WhatsApp](docs/assets/screenshots/store-deal.webp)

Amounts are in Brazilian reais because the online store integration works in reais. Without a store, you can choose among 12 currencies.

### Automate the first few questions

Set up an optional bot to ask for details and hand the conversation to a person with a private summary.
You can also connect an AI agent to your knowledge base, give it access to selected tools, let it see
the photos customers send or enable voice note transcription. With an online store connected, the agent also finds products and tells their price.

![An AI agent and its test: asked for something warm for the sofa, it offers a wool throw of the store with the price](docs/assets/screenshots/ai-agent.webp)

A flow can also look up or send data to your other systems, such as an online shop, and those
systems can start a flow through a webhook, for example when an order is paid.

Draw the flow on a canvas and test it before customers see it: the trace shows each step it took.

![The flow editor with the path of a test in green and, beside it, the trace of each step](docs/assets/screenshots/flow-trace.webp)

See [all the screenshots](docs/screenshots.md). They show an invented shop, and the AI answers in them are scripted.

## Get started

Follow the [Docker Compose guide](docs/self-hosting.md) to set up your inbox and link a test number
with a QR code. The setup page creates your first workspace and opens the inbox. You can start
on your own and invite teammates later.

- [Install a published version](docs/self-hosting.md#install-self-hosted), never the latest commit of `main`, and [update it](docs/self-hosting.md#update)
- [See what changed in each version](CHANGELOG.md)
- [Run the real-phone checklist](docs/self-hosting.md#go-live-check-with-a-real-phone)
- [Manage team access](docs/self-hosting.md#accounts-and-access)
- [Set up a custom domain with DNS and HTTPS](docs/self-hosting.md#brand-and-domain-white-label)
- [Configure bots](docs/user-guide.md#bots-and-ai-agents) and [AI providers](docs/user-guide.md#ai-providers-connections-and-ai-agents)

## GDPR and LGPD compliance

SuperBaileys has the features to comply with the GDPR (European Union) and the LGPD (Brazil):

- [Give a person a copy of their data](docs/user-guide.md#privacy), with messages and files, in an open format.
- [Erase a person](docs/user-guide.md#privacy) from contacts, conversations, groups, deals and files. The audit log stays, without who they were.
- [Choose how long data is kept](docs/user-guide.md#privacy); what is older is deleted every day.
- [Register each request](docs/user-guide.md#privacy) with the deadline of the law.
- [Keep a person out of AI](docs/user-guide.md#privacy), see which systems receive data and download a record of processing.
- [Delete a workspace](docs/self-hosting.md#erase-a-workspace-or-an-account) with everything in it when it is no longer needed.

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
> The maintainers do not condone any use that violates the
> [WhatsApp Terms of Service](https://www.whatsapp.com/legal/terms-of-service). You are responsible
> for how you use this software. Respect people's privacy and only contact people who have agreed
> to hear from you. Never use SuperBaileys for spam, stalking, or covert monitoring. We discourage
> bulk messaging and unsolicited automated messages.

See also the [Baileys disclaimer](https://github.com/WhiskeySockets/Baileys#disclaimer).

[Back to features](#what-it-does)
