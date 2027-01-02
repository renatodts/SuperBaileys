# Using SuperBaileys

Manage WhatsApp conversations, contacts, sales and optional automation for yourself or a team.

| Section                                                                             | What                                             |
| ----------------------------------------------------------------------------------- | ------------------------------------------------ |
| [First visit](#first-visit)                                                         | The welcome, the tour and the first steps        |
| [Shared inbox](#shared-inbox)                                                       | Direct messages, groups, files and private notes |
| [Settings](#settings)                                                               | the categories of Settings and who sees each one |
| [Brand and domain of a workspace](#brand-and-domain-of-a-workspace)                 | Name, colour, logo and address of the panel      |
| [CRM and sales](#crm-and-sales)                                                     | Contact details and deals                        |
| [Privacy](#privacy)                                                                 | Copy, erasure, requests and how long to keep     |
| [Bots and AI agents](#bots-and-ai-agents)                                           | Flows, handoffs, tools and transcription         |
| [AI providers (connections and AI agents)](#ai-providers-connections-and-ai-agents) | Provider keys, usage limits and LiteLLM          |

## First visit

The first time a person opens the inbox, a welcome offers a tour of about a minute: a light goes over the
screen and says what each place is for. The arrow keys move it and Esc leaves it. **My profile → Details →
Take the tour again** repeats it at any time.

Who manages a workspace also sees the **First steps**: connect a number, invite the team, create a quick reply,
build a flow and take a conversation. Each one is checked by itself when it is done, and **Hide** puts the
card away.

## Shared inbox

After [linking a number](self-hosting.md#first-conversation), sign in at `/login` to see live conversations across your assigned workspaces. Choose **Take ownership**
or reply to take a conversation. You can transfer it, give it back with **Return to Waiting** (More options),
leave a private note or resolve it. A new customer message reopens a resolved conversation.

**Search** finds anyone by name or phone, and any message by its words, in every conversation you can see, resolved ones
included; the view and the filters do not narrow it, except a workspace picked in **Filters**. It also shows contacts that have no
conversation yet. A message found opens the conversation at that point, and nothing is marked as read until you get to the last
message. **Alt + K** puts the cursor in the search. Right after an update that brings the search, messages can be searched a few minutes later.

The conversation follows new messages by itself. If you scroll up to read older ones it stays where you are, and a button shows
**New messages** when one arrives: press it to go to the end. The test of a flow, the test of an AI agent and the AI that builds bots
work the same way.

**Read receipts are on, and each agent can turn them off.** With **Mark messages as read on WhatsApp** on, in **My profile → Conversations**,
the customer's ticks turn blue when the agent opens a conversation assigned to them. With it off, neither opening nor
replying turns them blue. A bot always marks what it answers.

**Bot after I resolve a conversation**, in the same place, is what happens to the bot when the agent resolves: ask each time,
always turn it on or always turn it off.

**Quick replies** are the workspace's saved answers. Type `/` in an empty message box, keep typing the
shortcut or a word of the text, and press Enter to put the answer in the box; it leaves only when you
send it. The lightning button opens the same list, also in the middle of a message. Workspace admins
write them in **Settings → Service → Quick replies**; `{{nome}}` becomes the customer's name and `{{atendente}}`
the agent's. Type `{{` in the text, or press the button in the box, to choose one; a variable that quick replies
don't have is shown in red.

**Signature.** In **My profile → Conversations** each agent can sign their messages: the customer reads the name in
bold above the text and the captions of files. Internal notes and voice notes are not signed.

**Language.** The panel is in English and Portuguese. In **My profile → Details** each person picks
one, or **Automatic** to follow the browser: Portuguese when the browser prefers it, English
otherwise. The choice changes only that person's panel; messages to customers, bots and what AI
agents read stay as they were written.

**Theme.** The panel follows the light or dark theme of the device. The menu under the person's name
(the picture at the top, on a phone) picks it with three icons, **System**, **Light** and **Dark**, for that device only; My profile
and Sign out are in the same menu.

**Who is there.** The conversation's header names the colleagues who have it open right now, and shows
when the customer is typing or recording. For that WhatsApp sees the number online while a conversation
of it is open, and the business phone may stop notifying new messages. It ends when nobody is looking,
or after five minutes without using the page.

**Your typing.** While you write a message in a conversation you are answering, the customer sees
"typing…" on their phone, and the message box says so. Notes and blank text never show it.

**Departments** split a workspace's conversations by team, such as sales or support. Workspace admins create them in
**Settings → Service → Departments**, pick who works in each, and choose the department of a number on its card in
**Devices**: new conversations of that number, and resolved ones a customer reopens, wait there. In
the inbox **Filters** shows one department, **My departments** or **No department**, and **Transfer** also
lists the workspace's departments; a conversation moved to a department waits for a person, without the
number's bot, until somebody resolves it. A department only filters: everyone in the workspace still sees and can take
every conversation. A bot can send customers to a department too (see **Transfer to department** in
[Bots and AI agents](#bots-and-ai-agents)); deleting a department that a flow uses names the flow before you confirm.

<details>
<summary>A bot that answers a department</summary>

Pick a **Bot** in the department's form and it answers whoever enters that department until someone takes the
conversation, instead of the bot of the number. It starts within about ten seconds, or follows its
own rule (only outside business hours, or after some minutes), in three cases: a customer of a
number of that department writes; a flow's **Transfer to department** block sends the customer there; a person
transfers the conversation there, and the dialog says that the bot will write to the customer.

- Customers already waiting when you pick the bot get no message; it answers when they write, if
  no person was asked for.
- When the bot hands over, or a person takes the conversation, it is out: the conversation waits
  for people, also after **Return to Waiting**. To let the bot back in, resolve the conversation or
  turn on **Bot in this conversation** in the **Contact** tab of the conversation.
- While the department's bot is off, the department works as if it had none.
- A bot never sends a customer to itself, and after three answers by department bots in 24 hours the
  next transfer by a bot waits for a person; the conversation's history says so.
- Groups choose their own bot and never use the one of a department.

</details>

<details>
<summary>Automatic distribution of a department</summary>

With **Distribute automatically** on, a waiting conversation goes, within about ten seconds, to the
person of the department who has waited longest for one. Who takes part: people of the department who left
**Receive conversations** on in the inbox, are using the panel (an open tab nobody touches for five
minutes does not count) and are below the department's limit of open conversations. Each person gets one
at a time and no more while three are not opened yet. A conversation not opened within five
minutes goes back to **Waiting** for somebody else, and one that a person returns does not come back to
them. The bot answers first when its rules let it in; a bot set to enter after some minutes enters
only if nobody was available. Groups, and conversations answered on the business phone, are never
distributed until the customer writes again.

</details>

**WhatsApp groups** the number is in show under **Groups**, with the author of each message and a
side panel listing the participants. A group moves to **Waiting** only when a message
mentions the business, mentions everyone or replies to one of your messages. Type `@` to mention a
participant, or pick **Everyone** to notify the whole group. Group photos and stickers show at
once; other group files download when an agent clicks the download button.

**Bots in groups** are off until a workspace admin picks a flow in the group's side panel (**Bot in
the group**), optionally with keywords and a list of who may or may not call it. The flow then
answers whoever mentions the number (or writes a keyword), quoting their message, and follows only
that person until the flow ends. It stays quiet while an agent has the group, for two hours after
an agent or the phone wrote there, and past its limits (6 runs and 20 bot messages per group per
hour). In groups a flow never reads or saves CRM data.

<details>
<summary>Session limits, attachments and voice notes</summary>

Sessions last 30 days. Ten failed attempts per address and email, or 30 per email, lock that
login for 15 minutes.

The gateway stores incoming images, audio, videos, documents and stickers in S3. Files above
`WA_MEDIA_MAX_MB` (64 MB by default) and downloads still pending after 24 hours (15 minutes when an agent asked) appear as
unavailable. While the file's keys are stored, the chat offers a button to download it or to try
again: the gateway asks WhatsApp and, when the file already left its servers, the business phone,
which must be online. The number must be connected. The API checks access to the conversation before serving media. Images display
inline, audio and video play in the chat, and documents are available for download.

Menus with buttons or lists, polls, events, places and contact cards show in the chat as cards. Their
options are read-only: answer by typing. A code sent with a copy option has a **Copy code** button,
and a card shows each phone with its own copy button. Poll votes update as they arrive, and a
customer's first vote brings the conversation back as a new message would. Some companies hide a
message from linked devices: the chat then says that it can only be seen on the phone. The
**Poll** button beside the attach button sends a poll with 2 to 12 answers. The panel
does not send buttons or lists, because WhatsApp accepts them only from its Business API.

Agents attach up to 10 files per send, 16 MB each, with the attach button, by pasting them in the
message box or by dropping them on the conversation. The list above **Send** shows each file with
a way to remove it and, where there is a choice, how it goes: photo, sticker or document; video or
document; audio or document. Files go one by one, in order, as separate messages; the text is the
caption of the first photo, video or document, or its own message after the files when none takes
one or it is longer than 1024 characters. If a file is refused, sending stops and the rest stays in
the list. The agent can open another conversation meanwhile: the files keep going, and the inbox
says so if one fails. Files not sent are lost when the page closes; the browser asks first.

Agents can also record a voice note. The API uses FFmpeg to convert voice notes to Ogg/Opus, videos
to MP4 (H.264 and AAC) and stickers to a 512x512 WebP, and serves MP4 audio to browsers without Ogg
support. A video or sticker that cannot be converted stays in the list to go as a document (a JPEG
or PNG, as a photo) on the next press.

</details>

### WhatsApp numbers of each workspace

**Devices** shows the numbers of one workspace. With more than one, pick it beside the title; **New number** adds to the
workspace on screen. A disconnected number of another workspace shows in a notice at the top, with a link to it.

### Remove a WhatsApp number

**Disconnect** on a number's card in **Devices** only pauses it: the conversations stay, and **Connect** brings it back.
To take a number off for good, an admin opens the three dots of its card and picks **Remove WhatsApp number**. The dialog says
how many conversations, messages and files go, and which bot, department, webhooks and store messages stop working; it
asks for a typed word before it goes on.

- Its conversations, messages and files are deleted for ever. There is no way back; a [backup](self-hosting.md) keeps them until it expires.
- Contacts and deals stay in the workspace. The deals no longer have a conversation to open.
- The number leaves the panel at once and frees its place in the workspace's limit. What was said on it is deleted in the
  background, which takes some minutes when there is a lot.
- The device leaves **Linked devices** on the phone. If the number was disconnected, look there: when WhatsApp could not
  be reached, the device stays on that list until you remove it on the phone.
- The messages on the phone itself are not touched. The same phone can be connected again later, as a new number, and WhatsApp may
  then send its recent history again.

## Settings

**Settings** has a menu of categories at the side; on a phone, the button at the top opens it.

| Category         | What is in it                                                                         | Who sees it                   |
| ---------------- | ------------------------------------------------------------------------------------- | ----------------------------- |
| My profile       | name, language, read receipts, bot after resolving, signature, password               | everybody, also by their name |
| Workspace        | its name and its audit log                                                            | workspace admins              |
| People           | the team and the invitations                                                          | workspace admins              |
| Service          | departments and quick replies                                                         | workspace admins              |
| Sales            | pipelines, deal fields and the online store                                           | workspace admins              |
| AI connections   | the AI providers with their keys, their use, audio transcription and knowledge search | workspace admins, super-admin |
| Brand and domain | the look of the panel and its own address                                             | workspace admins, super-admin |
| Privacy          | requests about personal data, how long to keep it, who gets it                        | workspace admins              |
| Platform         | accounts, workspaces, AI defaults, the installation (mode, currency...), audit log    | the super-admin               |

The super-admin says in **Platform → Installation**, under Operation mode, how the installation is used: Personal or Workspaces. In Personal there is one workspace, and
no pickers ([what each mode shows](self-hosting.md#first-conversation)). The rest of this page describes Workspaces, which has everything.

**Currency**, in the same tab, is the currency of every amount in the platform: deals, discounts, fields of an amount and what bots
write. Changing it converts nothing: saved amounts keep their numbers. While an online store is on, the currency cannot change: the
store sells in it too. Fields
of an amount show its symbol and format what you type: "2500" becomes "2.500,00".

**SuperBaileys branding**, in the same tab, shows or hides "Powered by SuperBaileys", at sign-in and in the menu, and the line at the bottom of the page that
invites each person to star the project on GitHub. The line goes away for good when the person answers it.

The categories of a workspace show one workspace at a time, picked at the top. In People, who manages several can also pick
**All workspaces**.

When a newer version of SuperBaileys is published, the super-admin sees a dot on **Platform** and, inside it, a notice with that version, a
link to what changed, a link to how to update and, when there are any, the breaking changes to read first. With no update, the installed
version is at the end of the page.

In Platform, **Workspaces** lists every workspace with its WhatsApp numbers and people. **New workspace** asks for its name, the AI
connections it may use and whether you will manage it. Open one to see and invite its admins, to join it, to rename it, to archive it or bring it
back, and to limit how many numbers and people it may have; blank is no limit. A limit refuses the next number or person and never takes away what is already there. An invitation that waits counts as a
person, and somebody in several workspaces counts in each.

In Platform, **Accounts** lists everybody of the installation, with a search by name or email. Open a person to see their
workspaces, the role in each, and how much they use the panel, or to generate a new password link. It does not open the
conversations or the contacts of a workspace.

The platform opens only on the main address of the panel. On a workspace's own domain the super-admin still sees **Platform** in the
menu: it says why it does not open there and has a button that opens it on the authorized address, in a new tab.

Old links to Team, Admin, the profile, and the store, fields and orders of Sales open the new place.

## Brand and domain of a workspace

A workspace admin gives the workspace its own look in **Settings → Brand and domain**: app name, main
colour and logo. What you leave unset follows the default brand of the installation, which only the super-admin edits, in
the same place, by picking **Default brand** at the top. People who work in a single workspace see its brand after they sign in;
people of several workspaces see the default one. Invitations show the workspace's brand.

When the installation offers it (ask who runs it), the **Domain** tab registers the workspace's own address, such as
`panel.yourdomain.com`, and shows the DNS records to create. The login page there already has the
workspace's brand. Only the workspace's people sign in there, and everyone sees
only that workspace. See [domains](self-hosting.md#brand-and-domain-white-label) for the details.

## CRM and sales

**Contacts** creates a customer record for each workspace when the first message arrives. Agents
can also add contacts manually or preview a CSV import before applying it. Matching records are
updated in place. Open the contact beside a chat to edit tags and custom fields (text, number, date,
a list with one or several choices, yes or no, e-mail, link or an amount of money); the contact's
page also edits the name and phone number. The history records each change. The contact's WhatsApp
photo shows beside the name when the person lets others see it.

A contact without a name gets the one saved in the address book of the connected phone, else the
name the person uses on WhatsApp; without either, the inbox shows the phone number when WhatsApp
tells it. SuperBaileys reads and keeps that address book for this. People you never talked to do not
become contacts, nobody sees the list in the panel, and it is deleted when the number is unlinked. A
name already shown is never replaced. Bots, AI agents, webhooks and `{{nome}}` never use the address
book's name, which may be a private note: they use the person's own WhatsApp name or one typed in
the panel.

**Start a conversation** on the contact's page opens a chat on one of the workspace's connected
numbers; nothing is sent until you write. A phone that never wrote is checked on WhatsApp first, up
to 50 new phones a day per number. In the inbox, the tag filter shows only conversations of contacts
with that tag.

Workspace admins can export one workspace's contacts as a CSV file, with the search and tag
of the list. The file opens in Excel and can be imported again, up to 10,000 rows at a time;
contacts without a phone are in the file but the import skips them.

The same customer can end up as two contacts, for example after an import. A workspace admin finds the
likely pairs under **Contacts**, tab "Duplicates", or opens a contact and chooses to merge it with
another. The comparison shows what stays and what does not before the merge, which cannot be undone.
Conversations, deals and tags of both stay together, and new messages reach the remaining contact.

The **Tags** tab of **Contacts** (for workspace admins) also helps to keep the tags tidy: a notice over the
list says what waits for a decision, and **Review** opens it. An AI
agent with the **Suggest tag** tool never creates a tag: it leaves an internal note in the chat and
links the contact to the name it suggests. **Review** shows each new name with its contacts; apply it
(change the name or pick a color first) to put the tag on all of them, or discard it. It also
lists tags that look alike, checked once a day: join them, which moves the contacts, flows and AI
agents to the tag that stays and cannot be undone, or keep them apart.

**Sales** has three tabs: In negotiation, Won and Lost. **In negotiation** is a Kanban board of the open deals, and
**Lost** is the same board with the lost ones. The default stages are New, Qualification, Proposal
and Negotiation. Each workspace can edit its stages. An open deal whose expected close date has passed is marked as late. Drag a card by its handle to change its place or
stage (or focus the handle, press Space and use the arrow keys); new deals start at the top.
Each deal keeps its contact, optional conversation, change history and reason for winning or
losing.

**Won** lists all that the workspace sold: the deals your team closed and, with an
[online store](#products-of-your-online-store), what was bought straight on its site. At the top is what was paid this month, by the
team and on the site; a sale made outside the store counts there on the day it was closed. The filters above the list show how many sales
are in each situation, such as those whose link was not sent yet. **See details**, or a click anywhere on the row, opens the sale over the list, with its next step or its order.

In a conversation, **Contact** and **Sales** open a panel beside the messages, and on a phone they are in **More options**.
**Sales** has **New deal**, the open deals and the history of what the contact bought, from your team or on the site of
your store; the number on its button is how much is in progress. A deal opens there with its next step, so a sale is
made, closed, sent and followed without leaving the conversation. On a wide screen the panel stays open from one
conversation to the next. What you typed in a new deal waits for you in its conversation until you close the page.

**New deal** opens the same form on the board, in the conversation and on a contact. Type the value or,
with an [online store](#products-of-your-online-store) connected, pick its products; then add a discount,
shipping or money received, and fill in the workspace's own fields. The title, funnel, stage, owner and date
come filled in, on one line that opens to change them.

- **Save in the pipeline**, the main button, keeps the deal open.
- The arrow beside it has **Mark as won**, for what is already sold. With products, and the store taking sales, it also
  gets the purchase link, which shows in the same place, ready to send. Nothing is sent by itself.

If the store does not answer, the form asks only for the value and says why.

The **deal page** starts with what the deal is worth. Under it, a box says how the sale is and highlights the one
next step: close the sale, send the link, renew it, or fix what is wrong. When it is with the customer or the store,
nothing is highlighted. An open deal is also moved or marked as lost there; **More options** reopens a won
deal, marks it as lost or deletes one. **Data** holds the title, value, owner, expected date and the workspace's fields, all changed
in one **Edit**.

A workspace with more than one sales process can have up to 10 funnels, each with its own stages.
Workspace admins create, rename, order and delete them in **Settings → Sales → Pipelines** and choose the default one,
where deals start when nobody picks a funnel. With two or more, the board has a funnel selector, and
a deal moves to another funnel by picking one of its stages in the chat or on the deal page. A funnel
that has deals, open or closed, cannot be deleted. Admins also define the workspace's own deal fields
(**Settings → Sales → Fields**), separate from the contact fields and filled on the deal page. A field with **Show when creating** on, as each one
starts, is also in the form of a new deal; none is required.

### Products of your online store

An admin can connect the workspace's online store in **Settings → Sales → Store**, which **Configure** in Sales opens: the address and the keys the store
gives, **Test connection**, then **Store on**. Any store that answers the
[store contract](store-contract.md) can be connected, if it sells in the [currency](store-contract.md#currency) of the platform; a secret is never shown again after it is saved.

With the store on, a deal has **Products and amounts**. One dialog lists what the store sells
with the price and stock of that moment; the deal's value becomes the total and is no longer typed. Later
the deal page marks a price that changed in the store, or a product that sold out, and
**Update prices** brings the current ones. Products come with their photo from the store, there and on its orders.

The same dialog, with one save, has the discount, the shipping
agreed with the customer (blank leaves the choice to them, 0 is free) and the money already received outside
the store. An agent gives up to the discount the workspace allows, 10% at first, and only an admin marks money
as received, unless the workspace lets agents do it.

### Purchase link of a won deal

While the store is on, a deal won with products
goes to the store, unless an admin turned off **Send sales and contacts to the store** in **Settings → Sales → Store → Sales**, and the box at the top of the deal page shows the purchase link and the way of the
sale: closed, link sent, paid with the order's number, and delivered. Deals closed before are never
sent; reopen one and close it again to send it.

- **Send on WhatsApp** sends the link to the customer in one click. Nothing is sent by itself. The page says who sent it last, also when it was the store,
  and the store sees when it left.
- Before closing, the panel compares prices and stock with the store and shows what changed. The store always
  charges its own price.
- An expired link has **Renew link**: the address stays the same, and the prices are updated.
- A change of products or amounts goes to the store by itself, until the order is paid. Reopening, losing or
  deleting the deal makes the link stop working, so the page asks first.
- A reopened deal says what the store still has. A link that was not paid is only paused: **Mark as won with the same link**
  makes the same address work again. An order that was paid goes on in the store, and **Mark as won again** only closes
  the deal again. After an order is canceled in the store, mark the deal as lost; to sell again, create another deal.
- If the store is down, the sale waits and is sent again by itself for 3 days. Then it stops, and
  **Try again** on the deal, or in **Sales** under **Settings → Sales → Store**, sends it.

### Contacts of your online store

The same switch keeps the store's copy of who bought from it: name, phone and the e-mail of the contact field chosen on
the page. If none is chosen and the store sells to somebody who gave only an e-mail, the panel makes a contact field for
it, **E-mail** with the name of the store, and chooses it.

- A contact goes to the store when it has a won deal with products of the store, or an order of the store. Nobody else
  goes. A deal won before the workspace had products on its deals does not count by itself.
- When the switch is turned on, those who already bought go at once; the sales won before do not.
- From then on each change of name, phone or e-mail goes by itself, also after the deal is lost. Joined and deleted
  contacts are told too. To have the store forget somebody, delete the contact here.
- **Settings → Sales → Store** shows, under **Contacts**, how many the store has, how many wait and which ones it did not accept:
  correct the contact and it goes again.
- With each contact goes a link to their conversation here, so the store's team opens it with one click, after signing in.
  Only who may see the conversation gets in. A contact without a conversation has no link.
- The same place has the address where the store reads the changes it missed, with **This platform's API key**, and when it last did.

### Orders of your online store

With the store on and its incoming webhook secret saved, every order of the store arrives by itself, also those bought
directly on its site. **Settings → Sales → Store** shows the address to give the store, when the last order arrived and,
if one was refused, why.

- The conversation shows them in **Sales**, beside the messages: products, total, payment, delivery, tracking and
  **Open in the store**. The order of a deal is in the deal, and shows its state there. The contact's page and the
  deal that was sold show them too.
- An order finds its contact by the sale, the phone or the e-mail. When nobody matches, a contact is created and
  says **Came from the store**. **Change contact** corrects a wrong one.
- **Sales → Won** has all of them. Those without a valid phone wait in **Without contact** until
  somebody chooses one.
- An order never changes a deal or sends a message. **Won** has filters for what waits for payment, what is
  paid and what was **Paid and canceled**.
- Once a day the panel checks the orders with the store and brings what is missing or old, including the orders from
  before the connection, which come when the store is turned on. **Settings → Sales → Store** says when the last check was and how
  many orders it corrected, and **Check now** makes one at once. A check does not bring back a contact
  you deleted when an order of theirs was already here: the new one waits in **Without contact**.

### Messages sent by your online store

The store's team can send a WhatsApp message from the store's own panel: a purchase link, a reminder, a tracking code. It
leaves from your number and shows in the conversation with **Sent by the store, by Bia**, which only your team sees.

- Each message comes from somebody's click there. Nothing is sent by itself, and one that failed is not tried again.
- It goes by the number of the customer's latest conversation. For who has none, choose the **Number for new conversations** in
  **Settings → Sales → Store**, in **Messages from the store**. If the number is disconnected, nothing is sent and the store is told.
- The conversation keeps its owner, its status and its bot. A new one begins resolved, and opens when the customer answers.
- A message that cannot leave within 10 minutes of the click is dropped, and shows as not sent.
- **Tell the store what happened to each message** starts off. Turn it on when whoever takes care of the store says that it
  already receives this.
- On a test panel it also has **Test numbers**: only they receive.

### Sales made in your online store's panel

The store's team can also register a sale there. It becomes a won deal here, in the first stage of your default pipeline,
and its page says **Asked for by the store, by Bia**. Its owner is [who Bia is here](#people-of-your-online-store). Who bought is found among your contacts or created.

- They can change the sale and give it up there too. The history of the deal says who it was.
- If you changed the deal after they opened their screen, their change is refused and they are asked to look again.
- A deal that you reopened stays open when they give the sale up. A sale whose order is paid no longer changes.
- This needs the sending of won deals on.

### People of your online store

**People of the store**, in **Settings → Sales → Store**, says who each person of the store is in this workspace. The sales they make in the
store's panel are then theirs here, and show in **Only mine**.

- Whoever has the same e-mail in both places is linked by itself, when the store gives the list of its team. It is read when
  the store is connected, every hour, and at once when the store says that it changed.
- For the others, an admin picks a user, or **Doesn't use this panel**. While somebody is left, admins see an alert at the top of **Sales**.
- A link also gives them the sales they had made there. A deal whose owner somebody chose or removed by hand stays as it is.
- It can be changed at any time, and stays when an e-mail changes in the store.
- When a user leaves the workspace, their sales stay with them, and an admin is asked again who that person is.
- After the account of somebody of your team is erased, their name and e-mail come back here while the store's list has them.

### Events of your online store

**Events**, in **Settings → Sales → Store**, lists what was sent to the store and what came from
it in the last 30 days: when, what, which deal, contact or order, how it ended and, for a failure, why. It shows no customer
data and no purchase link. Only admins see it.

- **Only failures** hides what went well.
- **Try again** is on what still waits, or stopped after 3 days, and on a check that failed. It sends that one now.
- What the store **refused** has no button: correct the deal or the contact, and it goes again by itself.
- What the store sent and was not taken, the store sends again by itself. **Check now** brings the order too.

### Turn the online store on and off

Whoever takes care of the store gives you its API URL and its API key. The two secrets and the other key are made once, by
either side, and typed on both. Never send them by chat or e-mail; use a password manager.

| Field in **Connection**     | What it is for                                        | On the store's side it is                                                        |
| --------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------- |
| **Store API URL**           | where the store answers                               | its own address, up to the integration (`https://store.example/api/integration`) |
| **Store API key**           | reading products, sales and orders                    | the key that opens its reading                                                   |
| **Outgoing webhook secret** | proves that a sale or contact came from this panel    | the secret of its own incoming webhook                                           |
| **Incoming webhook secret** | proves that an order or a request came from the store | the secret of its own outgoing webhook                                           |
| **This platform's API key** | lets the store read the changes it missed             | the key it reads this panel with                                                 |

Two URLs go to the store: **Incoming webhook URL** (in **Orders**), where it sends its events, and **This platform's API
URL** (in **Contacts**), where it reads the changes.

1. In **Settings → Sales → Store**, fill in the fields and press **Save**, then **Test connection**.
2. **Store on**: products in deals, orders arriving and the daily check. The orders the store already has come now, and
   buyers nobody knew become contacts. With the outgoing webhook secret filled in, deals won from now on and those who
   bought go to the store, with the customer's name, phone and e-mail. Nothing is ever sent to a customer by itself.
3. To connect without sending, open **Sales** in the same list before turning the store on, turn off **Send sales and
   contacts to the store** and press **Save**.
4. Look at **Events**: there should be a check that ended well and, after the first won deal, a sale.

To stop, turn off **Send sales and contacts to the store**, and only what is sent stops; or turn off **Store on**, and everything
stops: products, sending, orders and the check. What was saved stays, and so does your choice of sending or not. When it is on again, the orders missed meanwhile come
with the check. A changed address turns the store off until you turn it on again.

## Privacy

What people may ask about their data, and what the workspace keeps.

**Erase data** on the contact's page is for when a person asks the company to delete what it keeps
about them. Workspace admins see it. The dialog counts what will go: the contact,
conversations, messages (those written in groups too), files and deals, the won ones as well. It
cannot be undone, so save first what the law makes you keep. After it:

- the audit log still says what was done, when and by whom, without who the contact was;
- orders of the online store stay in the list, without the data of who bought;
- old messages and orders that arrive later, by WhatsApp's history or the store, are not stored
  again; if the person writes again, a new contact starts from there;
- WhatsApp keeps its own copy on the phones, and an online store or AI provider that received data
  keeps theirs: ask each of them.

**Download data**, beside it, gives a ZIP with what the workspace keeps about that person, for when they ask for a copy: their
fields, conversations with the files, deals, orders and who else received the data. Colleagues appear as "team", and other people of a group are left out.
Keep the file safe and send it only to the person: it has the internal notes too. Files over 2 GB in all are listed and left out. Contact cards they sent are
counted, not shown, because they are of other people. If the contact is joined to another or erased meanwhile, the download fails: try again.

**Settings → Privacy** (workspace admins) keeps what the law asks about these requests:

- **Requests**: register what a person asked and the day it arrived. The deadline comes from the company's law, 15 days for the LGPD or
  one month for the GDPR, and a late one is marked. **Answer** says how it ended. Downloading or erasing a person's data answers the
  open request of that kind, or registers one already done. After an erasure the request stays, without the name.
- **How long to keep**: messages, files and contacts without activity stay forever unless you choose a time, from 3 months to 5 years. The
  dialog counts what is that old before you confirm. Deleting starts 24 hours later and goes on every day; until then you can change it back.
  Contacts with a deal, an order, an open request, or "Don't send to AI" or "Don't use bot" on stay, and so do open conversations, without their old messages.
- **Who receives data**: the AI providers, online store and integrations that are on now. Other systems keep their own copy.
- **Who answers for the data**: the company's law, legal name, e-mail for these requests and legal basis.

**Download record**, above the list, gives a text with what the law asks a company to write down about its use of data: purposes, kinds of data, how
long, who receives it and security. What only you know, such as the country of each provider, is listed at its end for you to complete.

**Don't send to AI**, on the contact's page, is for who objects to it. No AI agent reads that person's messages, in groups too, and their voice notes are not
transcribed; a flow that reaches an AI step hands the conversation to the team, and a "Deal" step leaves empty what the AI would fill. **Don't use bot** stops the whole bot.

What the features do for each article of the LGPD and the GDPR, and what they do not reach, is in [Privacy](privacy.md).

## Bots and AI agents

Bots are optional. A bot can reply until a person takes ownership of the conversation.

The page has four categories: **Flows**; **AI agents** (the agents, Skills, Knowledge base and Default
tools); **Integrations** (External tools and Credentials);
and **Reports**. A flow opens on its board, over the whole window; its name, when it steps in and where it
is used are in the **Settings** tab, and deleting it is in **More options**.

- **Flows** (`/bots`) combine messages, menus, questions, conditions, tags, handoffs and end steps.
  A new flow starts with an **AI chat** that answers the customer and passes the conversation to a person. It
  has the workspace's AI agent when there is only one; otherwise its block asks for one, and the flow is
  saved and turned on only after you choose it.
  Each flow opens as a board of blocks and arrows (AD-063) that fills the window, with the tools
  floating over it (AD-122). **Add block** opens the list: click a block or drag it to its place. Drag an
  output's handle to the next block, or drop it on an empty spot to pick what comes next; the plus on
  an arrow puts a block in the middle of it. Select a block to edit it in the side panel, and
  "Tidy up" lays the board out again. Block positions are saved with the flow.
  - **Test** talks to the flow as a customer would, and nothing reaches WhatsApp. It lights the blocks and arrows
    the conversation passed, and puts a small box over each block with what happened there. Select a box, or open
    the **Trace** tab, to see each step in order: why the flow took that way, the other ways it had, what
    the step knew at that moment, and what the AI or the HTTP call received and answered. Passwords, keys and
    tokens show as dots.
  - To move around: the wheel or two fingers, Space or the middle button and drag, the **Hand**, or the
    minimap. Ctrl (⌘ on a Mac) and the wheel zoom; Shift + 1 shows the whole flow.
  - To work on several blocks: drag a box around them or Shift + click, then move, duplicate, copy or
    remove them together. The right button opens the same actions.
  - **Undo** and **Redo** cover every change of the board and of the blocks' texts. Leaving with changes
    not saved asks first. Press `?` for every shortcut.

  A workspace admin can save answers to contact fields, test a flow, set business hours and entry
  conditions, and choose the one bot of each number on the Devices page. A handoff leaves a private summary for the team.
  Disable bots for a contact or just the current chat in the **Contact** tab of the conversation.
  A first message that already asks for a person (the flow's handoff words) gets only the handoff
  reply. After a run ends, the bot waits 12 hours by default before answering again (see **Continuous service** for a bot that does not wait).
  You can change this delay under **Resume after**. Each conversation allows up to three runs a day.
- **Loops:** a flow may go back to an earlier block. If it goes round without the customer writing, the same text of a
  message block is sent only once, and the next **AI chat** that already acted waits for their answer. An AI that comes back
  after a new message or an HTTP request goes on at once, with its tools. A loop with no question, menu or AI chat is
  marked on the board: it stops after 10 blocks and a person takes over. "Test" stops at the same limits as a real
  conversation and says so.
- **Variables** in a block's texts are highlighted, in the panel and on the board. Type `{{` or press the
  button inside the text box to pick one: the list has only what that block can use (what came before
  it in the flow, webhooks, the contact). Click a highlighted variable to swap it. One that nothing
  fills is shown in red, and a flow is not saved with a new one.
- **HTTP request** (a block of the flow) calls another system, such as a shop or a schedule, with
  an `https://` address, optional headers and a JSON body. Variables, the contact's name and
  contact fields work in the path, the query, the headers and the body. Parts of a JSON answer are
  stored in variables for the next blocks (`order.items.0.name`), up to 500 characters each. The
  block has one output for success and one for errors; with nothing connected to the error output a
  person takes over. A call waits up to 15 seconds and is never repeated when it may change data.
  "Test" makes a GET at once and asks before any other method: send it for real or simulate the
  answer. Admins see each call in the conversation's history (site and result only).
- **Deal** (a block of the flow) creates a deal for the customer in the sales funnel, linked to the
  conversation. The title, the value and the stage are written in the block, may use the flow's
  variables (an answer, a field of an HTTP answer or of a webhook), or are filled by an AI agent
  from the conversation. The deal is created after the bot's message is sent; when a value is not
  readable, a stage is gone or the AI does not answer, the deal is still created with the rest and
  the conversation's history says what was left out. With several funnels the block picks one;
  otherwise it follows the default. The block can also give the deal an owner, an expected close date
  (in a number of days, or written) and values for the workspace's deal fields, each written, from
  variables or found by the AI. The deal's owner does not take over the conversation. The bot builder
  knows every funnel, person and deal field too. An open deal with the
  same title is not repeated, and groups skip the block. "Test" shows the deal it would create and
  creates none.
- **Transfer to department** (a block of the flow) ends the bot and leaves the customer waiting in the
  department you choose, for example sales or support. The department's automatic distribution, when on, gives
  the conversation to a person. If nobody is available the customer waits in the department and is told
  nothing more, so say what comes next in the block's message. If the department has its own bot, that one
  goes on with the customer; this one stays out until somebody resolves the conversation, also after
  **Return to Waiting**. An **AI chat** block has its own
  **Department for the attendant**, used whenever that chat hands over to a person (the department's bot does not answer then), and any of its
  routes can lead to a **Transfer to department** block. If the department was deleted, the customer still
  waits for a person and the conversation's history says so. In a group the block works too, but
  groups are not distributed automatically. "Test" says which department it would be.
- **Credentials** (`/bots/credentials`) keep the access to those systems: an API key in a header, a
  bearer token, or a user name and password. A workspace admin saves them once; they are
  stored encrypted and never shown again, on screen or in logs. Each one belongs to a site and is
  sent only there: moving it to another site asks for the secret again. One in use by a flow cannot
  be deleted.
- **Webhooks** (in the panel of the flow's trigger block) start the flow when another system sends a
  `POST` with JSON, such as an order paid in a shop. Choose the WhatsApp number, which field holds
  the phone, and the fields to use as variables. Phones outside Brazil must come with `+` and the
  country code; without it a number is read as Brazilian. "Address and instructions" shows
  the full address and what to send at any time: copy it to the other system. For a webhook made
  before this version, the address appears after its next call. Whoever has it can start the flow, so make a new one if it leaks; the old one stops
  at once. For systems that sign what they send (HMAC SHA-256), add the signature header and its
  secret. The last 20 calls show what happened and why a flow did not start: for example, the
  conversation is in progress, or someone of the team wrote in the last 2 hours.
  **People who never wrote to the number** get a message only with the switch for new contacts on, at
  most 20 a day per number: WhatsApp can ban numbers that write to strangers, so use it for people
  who expect the message. When the flow ends the conversation stays resolved, unless a customer's
  message got no answer.
- **Create with AI** (a button on the flows list, a flow and an AI agent) builds and changes bots by
  conversation. Say what the bot should do; the AI asks for what is missing, with answer
  buttons, and shows a preview: **Warnings** first (what the account does not have, what is still open),
  then `+` created and `~` changed (with today's text and the new one). A second AI, which did not take part in the conversation, checks each
  proposal against what you asked before you see it, and sends it back to be corrected up to twice; a big
  request is split among up to four AIs working at the same time. The panel shows each step, and **What
  you asked for** lists your requests, done or not. A check can be wrong: read the preview before applying. **View on canvas** highlights the new and changed blocks. Nothing is
  saved before **Apply**, and **Undo** takes back the workspace's last apply while nobody changed
  or started using it. A created bot is born inactive and without a number. It uses an
  AI connection that the workspace may use (one with a model) and at most 30% of its monthly token limit for the workspace, checks
  included, so the bots keep the rest. Save your edits on the page before asking for changes.
- **Continuous service** (in a flow's settings, off by default) is for bots that serve customers without always going to an
  attendant. When the customer stops answering for 30 minutes, the message limit is reached in an AI chat, or the AI chat gives its last
  answer, the bot closes the service instead of leaving it waiting, and answers at once when the customer returns, so the
  hours to answer again do not apply. The flow starts from its beginning. If an AI chat took part, the AI writes a short summary of
  what the customer wants, what was agreed and what is pending: the team sees it as an internal note, and the AI goes on from
  it in the next service. Each summary is one more call to the model.
  A person is still called when the customer or the flow asks for one, when the AI fails or its tokens end, after invalid answers, when the limit stops a flow outside an AI chat, or
  when a message of the customer has no answer. **Daily bot message limit per customer** (100 by default, up to 500)
  keeps two robots from talking forever: past it the conversation waits for a person, and the bot stays silent there until a person
  lets it back in. A flow that only gives a notice keeps the hours to answer again. Groups and
  webhooks are not affected.
- **Simulate typing** (per flow, off by default) makes the bot answer after a pause:
  each reply waits a random time between the flow's **Minimum wait** and **Maximum wait** seconds (1 to 120),
  shows "typing…" on the customer's phone for a time that fits the text, and a turn with several
  texts arrives as separate messages. The panel shows each planned reply with "Bot waiting" or
  "Bot typing…"; when a person takes, moves or answers the conversation, or the bot is switched
  off, the planned replies are not sent. It covers the flow's AI chat answers and group bots too.
  The test chat answers at once. The bot marks the customer's messages as read right before it
  answers: when its "typing…" starts, or just before the reply when Simulate typing is off.
  WhatsApp shows "typing…" only while the sender is online, so the
  number shows as online while the bot types and goes offline 30 seconds later (at most 2 minutes
  in a row, then at least 30 seconds offline); during that time the business phone may not get push notifications.
  What a reply does (next step, route, handoff, tags, fields, deals, internal notes and the end
  summary) happens only once its last message is sent; a reply that is not sent does none of it.
  When the customer writes before an AI chat reply is sent, the reply shows struck through as
  "Reconsidered" and the AI answers again with the new message (up to 3 times in a row).
  Each MCP tool that changes data runs either **Right away** (while the AI thinks, even if the reply
  is re-evaluated) or **After sending** (only once the reply is sent; the default for new tools).
- **Reports** (`/bots/reports`) show, per flow and period (last 7, 30 or 90 days or
  custom dates, in the workspace's time zone), how many runs each flow had, finished, handed off,
  ended without an answer or with an error, lost to an attendant or were interrupted. Group by
  the flow a run started in or the flow it ended in after bridges; open a row for its end reasons.
- **AI chat** gives an agent a goal and a set of routes. The agent can continue the current
  flow, switch flows, hand the chat to a person or return no decision. Only the worker calls
  the model.
  After you resolve a conversation, the customer's next message starts a new service: the agent knows what was
  said before as short quotes, but does not act on an old request. When someone of the team had the conversation and
  lets the bot back in without resolving, only messages nobody answered are still open for it.
- **[AI agents and connections](#ai-providers-connections-and-ai-agents)** let admins configure
  tools for selected contact fields and tags, deal creation and movement (in any of the workspace's
  funnels, by name), time, calculations,
  page retrieval and web search. Skills load workspace or global instructions on demand.
  Each tool shows **Enabled** or **Disabled** and follows the installation's global default until someone
  presses **Edit** and turns it on or off for that agent; **Use default** gives it back. Global skills and
  global MCP servers appear as a list to read; **Edit** shows their switches.
  The **Internal note** tool lets an agent leave the team a note in the chat, signed with the AI
  agent and the flow (at most one per reply and 3 per run). The **Suggest tag** tool proposes a new
  tag to the team (at most 3 per run); nothing is created until an admin applies it. Contact fields
  and tags that the AI fills or suggests on its own can be switched off for one contact in the **Contact** tab, or for a
  whole workspace in Bots › AI agents › **Settings**, which also shows which agents have those tools on; the
  bot keeps answering either way. With a deal tool on,
  **Deal data** says which data of a deal the agent may read and fill: the owner, the expected close date and
  each deal field. Nothing is picked at first. The agent never takes a deal from a colleague, and
  changes a value already there only after reading it.
- **External tools** (`/bots/mcp`) connect AI agents to the workspace's other systems
  (stock, schedule, orders) through remote MCP servers (Streamable HTTP). A workspace admin adds
  the server's `https://` address and optional headers (stored encrypted, shown only by their
  last 4 characters), discovers its tools and ticks them per agent on the agent page. Tools the
  server marks read-only run for real in the test chat; the others are only described there. In a real
  conversation a tool that may change something is recorded before the call and never repeated
  with the same arguments in that run. Groups never get MCP tools.
- **Knowledge base** (`/bots/knowledge`) holds a workspace's documents for its AI agents:
  pasted text (up to 200,000 characters), a PDF with selectable text (up to 10 MB; scanned PDFs
  have no text to read) or one public web page, which **Refresh** reads again. A workspace admin
  manages them; each workspace has up to 200 documents and 2,000,000 characters. An
  agent with the default tool **Search knowledge base** searches them in real conversations, groups included, and in the test chat. Anything in the base can
  be quoted to customers, so keep internal information out of it. Each document is cut by subject, so clear
  titles and one question with its answer in each block help the agent find them.
- **Knowledge base search** (**Settings › AI connections › Knowledge base search**) helps agents find the right answer when
  the customer uses other words than the document. It is off at first: the search is then by words alone, and nothing is sent to an AI
  provider to store or search documents. A workspace admin turns it on by picking a connection that offers embeddings (OpenAI, Google Gemini,
  Mistral AI, Cloudflare Workers AI, OpenRouter, LiteLLM or an OpenAI-compatible server; Anthropic and Groq do not) and a model, already
  filled in for the first four. The list has only the models that make embeddings: a model for conversations, such as the ones of a ChatGPT
  login in LiteLLM, does not work here, and the page says when a connection has none. That provider then receives the documents and what the agent looks up. The documents are prepared in the
  background and the page shows how many are ready. If the provider fails, its free quota ends or the connection's monthly limit is
  reached, agents go on searching by words and the page says so. On Cloudflare the free daily quota is the same one that transcription uses.
- **Store products.** When the workspace's [online store](#products-of-your-online-store) is on, an agent with the default tool **Search store products** looks
  products up in the store while it answers: name, description, current price, page and photo addresses, and whether the
  quantity the customer wants is in stock. It never learns how many units there are, though somebody who asks for one quantity
  after another can work it out. When the customer asks for a photo or wants to see a product, the agent sends the photo itself as a WhatsApp image, with the product's name under it, before its answer: up to 3 photos an answer. To keep an agent from sending photos, say so in its instructions. In the test chat the photo is only shown. Nothing about the customer goes to the store. When the store does not answer, the agent says that someone will confirm.
- **Settings → Platform → AI defaults** lets the super-admin choose which tools are on by default for every AI agent (CRM and sales tools
  start off, the others on) and the search limits. Web search stays
  off until a provider is configured. Choose Tavily or a self-hosted SearXNG instance and set
  daily limits per workspace and monthly limits per installation.
  It also publishes global MCP servers (any address the guard allows, `AI_PRIVATE_HOSTS`
  included) with a daily call limit per workspace (default 200, 0 blocks). The admins of a workspace can hide
  a global MCP server or global skill from it on its list, and a default tool in
  Bots › AI agents › Default tools (`/bots/tools`).
- **Audio transcription** (**Settings › AI connections › Audio transcription**) turns a workspace's received and sent voice
  notes into text under the player, and AI agents read that text instead of an audio placeholder.
  It is off until a workspace admin turns it on and picks one of the AI connections it may use that
  serves transcription (OpenAI, Groq, Mistral AI, Cloudflare Workers AI, LiteLLM or an
  OpenAI-compatible server) and a model (for example `whisper-large-v3-turbo` on Groq,
  `voxtral-mini-latest` on Mistral AI, or `@cf/openai/whisper-large-v3-turbo` on
  Cloudflare; the worker converts audio to MP3 for Mistral and Cloudflare). Only the selected provider receives the audio. Each connection has a monthly limit of audio minutes per workspace (default
  300; 0 blocks). Synced history is transcribed only when someone presses **Transcribe** on it.
  To clear the workspace's saved connection, choose **None** there.
  The worker reads audios from S3, so it needs the same `S3_*` variables as the gateway; without
  them it still boots and logs a warning, and every transcription fails as not stored.
- **Read images** (a switch of each AI agent, off by default) lets the agent see the photos customers
  send. See [Photos in AI answers](#ai-providers-connections-and-ai-agents).

**Greeting and away messages of the WhatsApp Business app** do not count as an agent's answer when
WhatsApp marks them as automatic: the chat labels them and the bot goes on. The customer still gets
both, so the bot's first message waits about five seconds to come after the greeting; consider keeping
only one of them. The bot's next messages do not have this wait. A message
typed on the phone still ends the bot's turn.

Before enabling a bot on a live number, run step 7 of the [go-live check](self-hosting.md#go-live-check-with-a-real-phone).

## AI providers (connections and AI agents)

Each workspace has its own connections in **Settings › AI connections**, which its admins add, change and delete:
pick a preset (OpenAI, Anthropic, Google Gemini, OpenRouter, Groq, Mistral AI, Cloudflare Workers
AI, LiteLLM, Ollama or any OpenAI-compatible URL) and paste the key. The connection is tried at once, and again
whenever you press **Test**. The key is stored encrypted with
`APP_SECRET` and only its last 4 characters are ever shown again. Each connection has a monthly token
limit per workspace (default 2,000,000; 0 blocks), under **More options**, and the page shows this month's use. A connection of a workspace
is used only there, at the cost of whoever owns its key; a workspace may have up to 20.

The super-admin can also share connections of the platform. They are in the same place, with **Shared connections** picked in
**Set up**; in Personal, the one list has them all.
**Choose workspaces** says which workspaces may use one; the others do not see it. The admins of a workspace see the name and the use of what is
shared with them, never the key, and cannot change it. The super-admin's list does not have the connections that workspaces added; the log of the
platform says when one was. In the Personal
mode a new one is active at once, and each is turned on or off with **Activate in this workspace** and, in its
three-dot menu, **Deactivate in this workspace**. A connection is not taken from a workspace while an AI agent
or the transcription there uses it. Every **Model** field opens the list of what its
connection offers and searches it as you type; a name that is not on the list can still be used, with a notice to check it.
Workspace admins then create **AI agents** (model, instructions, temperature, maximum tokens) and
try them in the editor's **Test** chat. A flow's **AI chat** step hands a WhatsApp
conversation to an agent ([Bots and AI agents](#bots-and-ai-agents)).

**Check before answering.** A switch in the **Advanced** tab of an AI agent, on for every agent. An answer that
states a price, a date or a deadline, speaks of payment, exchange or delivery, promises something, says that
something was done, or comes after a tool that changed a deal or another system is read a second time by the AI
before the customer gets it. Plain talk goes straight out.

- The second reading compares the answer with the agent's instructions, the knowledge base, the tools it used and
  the conversation. With an online store on, it also reads the store's products now: another list price is corrected, while a discount or condition you wrote stands. What the customer claims proves nothing. What it finds goes back to the agent, which corrects the answer once.
- If the reading fails, the answer goes out as it was. If the correction fails, the customer reads that someone
  of the team will continue, and the conversation goes to a person with a note of what could not be confirmed.
- A checked answer takes a few seconds more, up to 40 in the worst case, and uses more of the monthly token limit.
  Once 90% of the month's limit is spent answers are no longer checked, so that the agent can keep answering.
- The agent's and the flow's **Test** chats run the same check and show, before the answer, what it found; the flow's **Trace** tab shows it too.
- It lowers the risk and does not remove it: write rules, and prices that are not in an online store, in the instructions or in the knowledge base.

**Photos in AI answers.** Turn on **Read images** in an AI agent and it sees the photos customers send,
not only that a photo came. The photos go to the connection's AI provider and use more of the monthly
token limit; how much depends on the model.

- The agent's model must accept images. OpenRouter, Mistral AI, Anthropic and LiteLLM say which ones
  do; for the others, or when they do not say, add the names to **Models that accept images** in
  the connection, under **More options** (the super-admin does it for a shared one). The agent's page warns when the chosen model is not known to accept them.
- An answer uses at most the 3 newest photos the customer sent since the bot last answered; after
  that, only the newest one. Photos older than 24 hours, or sent before someone of the team wrote in the
  conversation, are not used. In groups only photos already downloaded count.
- Once 90% of the month's limit is spent the agent goes on without photos, so that it can keep
  answering. If the provider refuses a photo, or it takes too long, the agent answers without it.
- Videos, documents and stickers are not read. A photo of a receipt never confirms a payment.
- The **Test** chats take text only: try photos with a real WhatsApp message.
- The worker reads the photos from S3, with the same `S3_*` variables as the gateway.

**Deleting a connection.** If an AI agent uses the connection or a workspace has transcription
enabled on it, the panel lists the agents and workspaces that block deletion. Switch those
agents to another connection and change or disable transcription for those workspaces first.
If only workspaces with transcription turned off have selected the connection, deleting it
also clears their saved selection. If an archived workspace still references the connection,
restore that workspace first so you can review its settings.

A connection's preset cannot be changed later: a Mistral connection created as a custom URL must be
created again with the Mistral AI preset to get its transcription settings. A Cloudflare
connection needs the account's address, `https://api.cloudflare.com/client/v4/accounts/<account
id>/ai/v1`, and an API token with Workers AI permission. Cloudflare's free daily
allocation (about 214 audio minutes of Whisper a day) belongs to that Cloudflare
account and is shared by every workspace using that connection; SuperBaileys does not guarantee it.
Mistral answers keys of accounts without a paid plan or credits with 402. Free provider
plans (Groq's free tier, Cloudflare's daily allocation) have low rate limits and may use what they receive
under their own terms; customer voice notes and messages are personal data, so choosing such a
plan is your call.

Connections may only reach public addresses. For the super-admin's to use a LiteLLM or Ollama running in this Compose stack,
list its host name in `AI_PRIVATE_HOSTS` (e.g. `litellm,ollama`); nothing else on the internal
network is reachable. A connection of a workspace never reaches these hosts: a server of its own needs a public `https` address.

<details>
<summary>Configure the optional LiteLLM proxy</summary>

1. In `.env` set `LITELLM_MASTER_KEY` (starts with `sk-`), the provider keys you use
   (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`) and `AI_PRIVATE_HOSTS=litellm`.
2. Copy `infra/litellm/config.example.yaml` to `infra/litellm/config.yaml`, list your models and set
   `LITELLM_CONFIG=./infra/litellm/config.yaml` (without it the example file is used).
3. `docker compose --profile ai up -d` starts `litellm` (port 4000, internal network only) next to
   the other services; restart the api once so it reads `AI_PRIVATE_HOSTS`.
4. As the super-admin, in **Settings › AI connections › Shared connections**, add a "LiteLLM" connection (its base URL comes filled in as host `litellm`,
   port 4000, path `/v1`, over http) with `LITELLM_MASTER_KEY` as the key, and press **Test**:
   it lists the `model_name`s of your config.

When LiteLLM runs without a database, a wrong key can return HTTP 400 with
`No connected db.` Check `LITELLM_MASTER_KEY` if you see that response.

</details>
