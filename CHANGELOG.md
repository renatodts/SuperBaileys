# Changelog

What changes for who uses or runs SuperBaileys, version by version. While the number starts
with 0, a new middle number, as from v0.1 to v0.2, may have breaking changes. Before an update read **Breaking changes** of every
version between yours and the new one, then follow [Update](https://github.com/renatodts/SuperBaileys/blob/main/docs/self-hosting.md#update).

## Unreleased: v0.1.0

The first published version. The numbers start at 0 because the project is in beta. It takes the place of an earlier `v1.0.0`,
which was withdrawn: the lists below compare with it, and an install made from it updates as from any older version.
It comes with [published images](https://github.com/renatodts/SuperBaileys/blob/main/docs/self-hosting.md#install-from-published-images), so an install
no longer has to compile.

### Breaking changes

- **AI agents follow the default of the installation.** A default tool that the installation has on is now on in every
  agent that did not force it off, agents made before this version included. The switch in Settings › Platform › AI
  is a default and no longer a ban: an agent can force a tool on. After the update, open Bots › AI agents and check
  the tools of each agent; what an organization hides stays hidden. Tools that write to contacts and deals start off.

- **A store built to the store contract** must renew an expired link only when `renewedAt` changes. Before, the same products
  and contact with an expired link were enough. SuperBaileys now also sends a version that changes only `linkSentAt`,
  which must leave the link and the prices as they are. A connected store that follows the old text needs this change first.
- **Custom domains behind Coolify**: deploy `infra/coolify/edge.yml` again by hand. A new domain never got its certificate
  with the old file.

### Added

- **Images for each version**, with a script that installs, updates, backs up and restores.
- **Operation mode**: Personal, Team or Multiple workspaces. The panel shows only what the mode needs. Existing installs start as
  Multiple workspaces, with the panel as it was.
- **Currency of the platform**: one of 12, with a mask in every amount. Existing installs stay in reais.
- **Privacy**: erase a person, give them a copy of their data, choose how long data is kept, register requests and keep a
  person out of AI. Nothing is deleted until a workspace chooses a time.
- **Brand and domain of each workspace**: name, colour, logo and domain. The organization's are the default.
- **AI agents see photos** that customers send. Off until you turn it on in each agent, because photos go to the AI provider.
- **Sales beside the conversation**: a panel with the contact, open deals and purchases, where a sale is made, closed and sent.
- **Bots and AI agents fill a deal's** owner, expected close date and custom fields.
- **Online store**: the store's panel can open a buyer's conversation, ask for a sale and send a WhatsApp message, and learns
  when a purchase link was sent.
- **List of accounts** for the super-admin, with search, access and usage.
- **Welcome, tour and first steps** for new people.
- The address and instructions of a flow's webhook can be seen again at any time.

### Changed

- **An agency is now called Organization and a company Workspace** in the panel and the guides. The commands and addresses
  keep `agency` and `company`.
- **Settings is one page** in place of Team, Admin and the profile. The old addresses lead to it.
- **The flow editor fills the window**, with undo, copy and paste, several blocks at once, a minimap and keyboard shortcuts.
- **Variables of a flow** are marked and picked from a list. A flow with a new variable that nothing fills is not saved;
  stored flows keep running.
- **Bots** has four categories: Flows, AI agents, Integrations and Reports.
- **Sales** has two tabs, In negotiation and Closed sales; pipelines, deal fields and the store moved to Settings.
- **One form for a new deal** everywhere, with products, discount, shipping and custom fields, and a deal page that shows the next
  step of the sale.
- Inbox, contacts and WhatsApp numbers are reorganized, and most screens show their shape while they load.
- Every organization has a default workspace. The update creates one, with the organization's name, in those that had none.
- The first start after the update adds an index to the messages; with a very large history it takes longer.

### Fixed

- Organizations made in the panel had no workspace, so their bots said that there was no active one.
- A sale asked by the store was refused when the buyer had only an e-mail.
- An AI connection with an internal address now says how to allow it.
