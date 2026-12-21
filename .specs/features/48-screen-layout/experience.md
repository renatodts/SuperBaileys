# Experience document: screen migration

The consolidated experience the backlog item asks for before approval. The same content, with
HTML prototypes beside screenshots of today's screens, is published for Renato at
https://claude.ai/artifact/J6aoeTC1roE2CgKzZmsTfU (Portuguese, product copy). Screens are named by
their English meaning (AD-041); the strings in quotes are the product copy.

Method: every screen and tab opened in the `pnpm e2e` stack on `9587f88` at 1280x800 and 390x844
as the master (`mara@`), an admin (`ana@`) and the super-admin (`sara@`), read against the audit
findings 7-14 and the UI guideline.

## Delivery

1. Components and copy: `Switch`, `ChipsInput` (optional database ids), `Menu`; every checkbox
   becomes a switch, every comma or line list becomes chips; the remembered company; the
   Transcription empty state.
2. Screens: contact page in cards; Numbers in cards with the history in a dialog; "Novo número",
   "Novo campo" and "Nova etiqueta" in dialogs; Sales filters behind one button on a phone; the
   phone conversation header with a "Mais opções" menu.
3. Deal order: drag a Sales card to any place of any stage, by mouse, finger or keyboard, saved
   for everyone.

## Components

- **Switch**: on/off with the label beside it and an optional help line under it. Saves at once
  when the option belongs to the page ("Não usar bot"); inside a form it counts on "Salvar".
- **ChipsInput**: each list item is a chip. A separator in the box, Enter or Tab confirms;
  separators are set per field (comma and line break by default, line break only for a select
  field's options, so "Campinas, SP" stays one option) and are read from the box's value, not
  from key presses (Android keyboards send none); pasting "a, b, c" makes three; Backspace in an empty box removes the last; duplicates are dropped; an invalid piece is
  marked and blocks the save with the field's message. With suggestions, a chip keeps the
  database id (tags, fields); restricted fields take only suggestions.
- **Menu**: a "Mais opções" button opening a list of actions; arrows move, Enter runs, Esc closes
  and returns focus.

## Screen by screen

| Screen                         | Change                                                                                                                | Part    |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ------- |
| Inbox list                     | no layout change; "Marcar como lida" becomes a switch                                                                 | 1       |
| Conversation                   | "Nota interna" and "Bot nesta conversa" become switches; phone header: today's primary action + "Mais opções"         | 1, 2    |
| Resolve dialog                 | "Lembrar minha escolha" becomes a switch                                                                              | 1       |
| Contacts list                  | no change                                                                                                             | -       |
| Contact page                   | cards per area (Atendimento, Etiquetas, Campos, Negócios, Conversas, Atividade); tags as chips; switches              | 1, 2    |
| Contacts › Tags                | "Nova etiqueta" in a dialog; remembered company                                                                       | 1, 2    |
| Contacts › Fields              | "Novo campo" in a dialog; select options as chips; remembered company                                                 | 1, 2    |
| Contacts › Import              | remembered company                                                                                                    | 1       |
| Sales board                    | remembered company; "Meus negócios" switch; phone filters behind "Filtros"; manual card order                         | 1, 2, 3 |
| Deal page                      | no change                                                                                                             | -       |
| Numbers                        | a card per number; history in a dialog; "Novo número" in a dialog; remembered company                                 | 1, 2    |
| Bots › Flows (list, editor)    | "Ativo", "Simular atendente", linked numbers and "Resolver a conversa" switches; hand-off keywords and hours as chips | 1       |
| Bots › AI chat step            | route fields as chips                                                                                                 | 1       |
| Bots › AI agents               | tools, skills, MCP tools switches; CRM tags and fields as restricted chips with ids; auto-fill switch                 | 1       |
| Bots › Skills, MCPs            | "Mostrar para a agência" switch; remembered company                                                                   | 1       |
| Bots › Knowledge base, Reports | remembered company                                                                                                    | 1       |
| Bots › Transcription           | empty state without an AI connection; "Transcrever áudios" switch; remembered company                                 | 1       |
| Bots › AI connections          | the agency's default tools as switches                                                                                | 1       |
| Group bot                      | keywords as chips; participants with switches                                                                         | 1       |
| Team, Admin                    | "Eu serei o master desta agência" and Admin › AI default tools as switches; layout already done by 45-default-org     | 1       |
| Profile                        | no change                                                                                                             | -       |

## Layouts

- **Contact page** (prototypes for both sizes): above 820 px a two-column grid, "Campos" (two columns of facts, "Editar
  campos" in its header) on the left; "Atendimento", "Etiquetas", "Negócios" stacked on the
  right; "Conversas" and "Atividade" full width below; "Excluir contato" last. One column on a
  phone.
- **Numbers** (prototypes for both sizes): header "Números de WhatsApp" with "Novo número" at the right. Each number a card:
  nickname and status badge, facts (Empresa, Telefone, Bot, Última atividade), actions
  ("Conectar" and the others of today), and the history line with "Detalhes".
- **Sales on a phone**: one row with the search box and "Filtros · n"; the panel holds Empresa,
  status and "Meus negócios". Cards have a drag handle; a placeholder shows the landing place.
- **Conversation on a phone**: back, name, today's primary action ("Assumir" or "Reabrir" when
  allowed, else "Resolver") and "Mais opções" with every other allowed action in today's order
  (Negócios, Contato, Transferir, Devolver, "Resolver" when not primary) and "Marcar como lida"
  as a switch item.
- **Transcription without a connection**: the card shows "Nenhuma conexão de IA ainda." and
  "Adicionar conexão" (masters) or "Peça a um master para criar uma conexão de IA." (others).

## Help texts and shortcuts

Each screen's title line, card descriptions, empty states and tooltips were read against the
ui-guidelines Copy rule (guide the person, never explain internal rules).

- Transcription: "Peça a um master para criar uma conexão de IA." over a disabled form becomes the
  empty state of criterion 13; the help line under the connection select stays.
- Numbers: the history block's "Pedidos na última hora: 0 de 40 (o botão Sincronizar histórico
  recente usa até 20)" explains a limit; it moves into the "Detalhes" dialog as "Pedidos na
  última hora: 0 de 40", and the limit shows only when it blocks the button (disabled reason).
- Contact page: the two switch descriptions stay as written; section headings become card titles.
- Sales on a phone: the filter button reads "Filtros" or "Filtros · n".
- Every other screen: no copy change found.
- Shortcuts: none added or changed; the chat's Alt+↑/↓, Alt+A, Alt+M, Alt+R and ? keep working on
  a phone header with the menu (the menu has no shortcut).
