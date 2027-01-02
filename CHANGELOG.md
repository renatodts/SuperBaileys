# Changelog

What changes for who uses or runs SuperBaileys, version by version. While the number starts
with 0, a new middle number, as from v0.1 to v0.2, may have breaking changes. Before an update read **Breaking changes** of every
version between yours and the new one, then follow [Update](https://github.com/renatodts/SuperBaileys/blob/main/docs/self-hosting.md#update).

## v0.5.0

The choices made once for the whole installation are in one place. The database does not change. Going back to v0.4.0: on Coolify, use Rollback
on the four apps, the api first.

### Changed

- **Operation mode, currency and SuperBaileys branding are in one tab**, Settings › Platform › Installation. Each keeps the value it had, and old
  links lead there.

## v0.4.0

A flow can keep serving a customer without a person, and the panel has a signature of SuperBaileys that the super-admin can turn off. Going back
to v0.3.0: on Coolify, use Rollback on the four apps, the api first. There, flows with Continuous service leave the conversation for a person again.

### Breaking changes

- **The panel shows "Powered by SuperBaileys"** at sign-in and in the menu, and a line at the bottom of the page invites each person to star
  the project on GitHub until they answer it. Both are on after the update, on workspaces' own domains too. If you offer the panel under your own
  brand, the super-admin turns both off in Settings › Platform › SuperBaileys branding.

### Added

- **Continuous service**, in the settings of each flow, off by default. When the customer stops answering or the message limit is reached in an AI
  chat, the bot closes the service instead of leaving it for an attendant, and answers again as soon as the customer returns. After an AI chat, the
  AI writes a summary as an internal note and goes on from it in the next service: one more call to the model each time. A person is still called
  when the customer asks, when the AI fails, when a message has no answer, or past the daily limit of bot messages for that customer (100, up to 500).

## v0.3.0

AI agents find answers by meaning and send photos of products, and each workspace can have its own AI connections. Going back to v0.2.0: on
Coolify, use Rollback on the four apps, the api first. Before that, turn off the knowledge base search of workspaces that use it. v0.2.0 counts
the tokens of that search in the monthly limit of the agents until the month ends: raise the limit if they stop.

### Breaking changes

- **AI agents send the photo of a store's product as an image** when the customer wants to see it, up to three an answer, instead of writing its
  address. It is on in every agent that searches the store's products, existing ones included, and needs object storage: without it the agent
  goes on writing the address. To keep an agent from sending photos, say so in its instructions.

### Added

- **Search the knowledge base by meaning**: AI agents find the answer also when the customer uses other words. It is off until an admin of the
  workspace picks a connection and an embedding model in Settings › AI connections › Knowledge base search. That provider then receives the
  documents and what the agents look up, and may charge for it.
- **Each workspace can have its own AI connections**, added by its admins with their own API keys in Settings › AI connections. Those of the
  platform keep working and stay with the super-admin.
- **Models are picked from a list with search** in AI agents, audio transcription, knowledge base search and the connection. A name that is not
  on the list is still accepted. The knowledge base search lists only models that work there and says when a connection has none.

### Changed

- **AI connections and audio transcription have a place of their own**, Settings › AI connections. Old links lead there.
- **Devices shows the WhatsApp numbers of one workspace at a time**, with a selector beside the title.
- Documents of the knowledge base are cut by subject. After the update the existing ones are cut again in the background, with nothing to do.

## v0.2.0

There are no organizations any more: only the platform and its workspaces. Going back to v0.1.0: on Coolify, use Rollback on
the four apps, the api first. It does not undo what the update changed in the data, and workspaces created since then open to nobody. On any other
install, restore the backup from before the update, which loses what came after it. From the version after this one, only a backup works.

### Breaking changes

- **Organizations are gone: there is the platform and there are workspaces.** After the update:
  - Every master of an organization is an admin of each of its workspaces, and other admins can change or remove them. Only the super-admin
    creates, archives and brings back workspaces, manages AI connections, sets the default brand and makes password links.
  - Workspaces of a blocked organization are archived: bring back the ones you need in Settings › Platform › Workspaces.
  - Limits of numbers and people count in each workspace, which starts with those its organization had, so the total may grow: check them in
    the same place.
  - Invitations to be a master that were not used stop working: invite the person to the workspace.
  - The brand of the organization becomes the default brand. With several organizations, or in the Personal mode, each workspace gets
    a copy of its own. The mode Multiple organizations is now Workspaces.
  - The domain of an organization goes to its workspace. When it has several, or its only one already has a domain, it waits for the
    super-admin to pick, in Settings › Platform, and opens as before until then. Who is signed in on it signs in once more.
  - Each workspace keeps the AI connections it used and what its organization hid from AI agents. Give it other connections with
    **Choose workspaces**, in Settings › Platform.
- **Commands**: `agency add` and `master add` are gone: use `workspace add --name <text>` and, for each workspace,
  `member add --workspace <id> --email <e-mail> --role admin`. `company add`, `company erase` and `--company` still work in this version, with a
  notice, but `--agency` is ignored: a new workspace has no admin until you add one.
- **Database and logs**: tables and columns say `workspace`. The old names work for the owner role in this version only. Log filters
  use `workspaceId`, not `companyId`.
- **A Postgres of your own** must be reached straight: a pooler such as PgBouncer refuses the `search_path` of each connection. Do not run
  `pg_dump` while the new version starts.
- **Read receipts are on for everyone**, also for who had turned them off. After the update, opening a conversation assigned to you also
  turns its older unread messages blue. Each person can turn it off in My profile › Conversations.
- **The customer's typing always shows**, and the option of each number is gone. While somebody has a conversation open, WhatsApp sees the
  number online and the business phone may stop announcing new messages.
- **AI agents check risky answers before sending them**: those with prices, dates, promises or actions, corrected when needed. It is on in every
  agent, existing ones included. Those answers take some seconds more, up to 40, and use more tokens. When one cannot be corrected, the
  conversation goes to a person. Turn off **Check before answering** in the agent's Advanced tab.
- **AI agents search the products of the connected store**: price, whether a quantity is available and, when the store sends them, the
  description and the addresses of the page and photo. It is on in workspaces with a store on, and the store's list price wins over another one in
  the agent's instructions. To turn off **Search store products**: for everybody in Settings › Platform › AI › Default tools, or for one workspace
  in Bots › AI agents › Default tools.

### Added

- **Search in the inbox**: people by name or phone, contacts with no conversation and any message by its words, resolved conversations
  included. After the update the API prepares the search of messages in the background, with nothing stopped.
- **A WhatsApp number can be removed with its history**, in the three-dot menu of the number in Devices. Contacts and deals stay. This cannot
  be undone.
- **An online store can sell in any of the 12 currencies**, the same one as the platform's. Stores in reais go on as they are.
  To use another, turn the store off, change the currency of both and turn it on: nothing is converted, and sales made before are not sent any more.
- **The test of a flow shows what each step did and why**, over each block and in the new Trace tab.
- **People of the online store** are linked to users by e-mail, or by an admin in Settings › Sales › Store, so a sale made in the store's
  panel has its owner here. The store needs the new, optional `GET /team`.
- Products of the online store show their photo beside the name, in the pickers, on deals and on orders. The store needs to send
  the new, optional `imageUrl`; `description` and `productUrl` are also new and optional, for AI agents.
- Quick replies highlight their variables and list them when you type `{{`.

### Changed

- **The queues of the inbox are called departments.** Saved flows, open pages and old links keep working.
- **Settings has a new order**: operation mode and currency are tabs of their own, and the default brand is in Brand and domain. On a workspace's
  own domain, Platform shows the way to the main address.
- **A new flow starts with an AI chat** instead of a welcome message and a menu. Existing flows stay as they are.
- **Sales** has one switch: In negotiation, Won and Lost. "Close sale" is now "Mark as won", and the buttons of a reopened deal say what
  happens to its link or order.
- **A connected store gets sales and contacts while it is on**, unless an admin turns that off. One that was not sending before the update
  stays that way until an admin turns it on.
- AI connections show only what matters, and in Personal each is activated or deactivated with one button.
- Read receipts and what the bot does after a conversation is resolved are chosen in My profile › Conversations.
- The switches of a contact read the other way around: on means that the bot answers.
- Tags and suggested tags are one tab of Contacts.
- Chats keep the typing box in place, follow new messages and show "New messages" to who scrolled up.
- Cards, dialogs and forms have one clearer layout, and loading shapes leave the screen sooner.

### Fixed

- A flow that goes round no longer repeats the same message: it says it once and waits for the customer. The editor warns about loops that never wait.
- After a conversation is resolved, the AI chat knows what was said before but no longer acts on an old request.
- Live updates in the panel could stop until a restart when the Redis connection dropped just as the server started.
- Reopening a deal no longer says by itself that it changed after it was paid or was canceled in the store.
- Some texts of the English panel were still in Portuguese.

## v0.1.0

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
- **Operation mode**: Personal or Workspaces. The panel shows only what the mode needs. Existing installs start as
  Multiple organizations, with the panel as it was; new ones are not offered that mode.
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
- **Theme**: system, light or dark for each device, in the menu under the person's name. The sign-out is there too.
- **Notice of a new version** in Settings › Platform, for the super-admin, with its breaking changes. The server asks GitHub for the
  latest version at most once an hour, and sends nothing about the install.
- **The bot builder checks its own work**: it compares each proposal with what was asked, corrects it and shows what is
  still open. A big request is split between writers. It uses more tokens of the organization's AI, inside the same limits.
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
- **A domain is changed in one place**, Brand and domain. A registration that waits for its DNS holds the address for 7 days, and the
  super-admin now needs the same DNS records as anyone when registration is on.
- **A bot's first message waits 5 seconds** after the customer's, so the greeting of the WhatsApp Business app comes first.
- What an action answers shows over the page and no longer pushes it down. Delete and other destructive actions are in the
  three-dot menus.
- The page of the WhatsApp numbers is called Devices.
- Inbox, contacts and WhatsApp numbers are reorganized, and most screens show their shape while they load.
- Every organization has a default workspace. The update creates one, with the organization's name, in those that had none.
- The first start after the update adds an index to the messages; with a very large history it takes longer.

### Fixed

- Organizations made in the panel had no workspace, so their bots said that there was no active one.
- A sale asked by the store was refused when the buyer had only an e-mail.
- An AI connection with an internal address now says how to allow it.
- After a reconnection to Redis, the gateway could stop hearing the panel's commands until its next periodic check.
- The flow editor could crash when its board was hidden or replaced while it moved.
- A long link or word from a customer no longer widens its box.
