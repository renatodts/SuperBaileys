# UI guidelines

The rules every screen of `apps/web` follows. A feature thread reads this file before it plans or
builds a screen, and its plan names any rule it departs from (with an AD row). Started by
17-chat-focus-keys (AD-037) at Renato's request: "salve isso de atalhos em uma especificação
central, como guideline de desenvolvimento de UI no projeto".

User-facing text (labels, tooltips, group names, dialog titles) is Portuguese. Code, comments and
this file are English (AD-041).

## Look

- The "Glass" design in `apps/web/app/base.css`: tokens `--ink`, `--muted`, `--glass`, `--sheet`,
  `--solid`, `--line`, `--rim`, `--shadow`, `--accent`, `--action`, `--radius`. Use them; never a
  raw colour outside `base.css`. Light and dark come from `light-dark()`.
- Icons only from `Icon` in `apps/web/app/visual.tsx` (one stroke path each, 24 px grid).
- Dialogs use `Modal` from `apps/web/app/ui.tsx` (native `<dialog>`, Esc closes, focus inside).
- Every screen works at 1280x800 and at 390x844 (the two `pnpm e2e` projects).

## Focus

The cursor is where the person's next keystroke belongs. Losing it costs a click per message.

1. **After an action, focus goes to where the work continues.** In the chat that is the message
   box: after "Responder", after a send succeeds or fails, after cancelling a reply or a recording,
   after picking or removing an attachment, after toggling "Nota interna". On a new screen with
   one main field, that field.
2. **Never disable the field the person is typing in while a request runs.** A disabled element
   drops focus to the page. Keep it editable, block a second submit in the handler, and on success
   remove only what was sent (`remainingText` in `lib/shortcuts.ts`).
3. **Async results never steal focus.** A request that settles later takes focus back only if
   focus is still in the same area or on the page body (`mayRefocus(placeOf(...))`). A live
   refresh (SSE) never moves focus.
4. **No automatic focus on a phone** (`(pointer: coarse)`): it opens the keyboard over the
   content. Gestures the person makes (tap "Responder", send) may focus.
5. **A dialog returns focus** to the control that opened it when it closes.
6. Move focus after React has rendered the element enabled (the chat's `focusBox` effect), not in
   the same tick as the state change.

## Keyboard shortcuts

All shortcuts live in one registry: `apps/web/lib/shortcuts.ts` (`SHORTCUTS`). The listeners, the
tooltips and the "Atalhos de teclado" dialog read it, so a key is never bound twice or shown wrong.

To add a shortcut:

1. Add an entry: `id`, Portuguese `label`, `group` (a dialog section), `when` (`idle`,
   `recording`, `always`), `keys`, `handled` (`dispatch` for a document listener through
   `matchShortcut`, `native` when the focused element already handles it, like Enter in the box).
2. Keys:
   - Alt + a letter (matched by `KeyboardEvent.code`, so a Mac's ⌥ that types a symbol still
     matches), Alt + ↑/↓, or a bare Enter / Esc / ? inside its scope.
   - Never Ctrl or ⌘ (browser and OS shortcuts: reload, close tab, copy, tab search); never
     Alt + ←/→ (back/forward); never the letters E, I, N, U or ` (Option on a Mac types accents
     with them: ⌥N is the tilde in "não").
   - Nothing matches with Ctrl or ⌘ held (AltGr on Windows ABNT2 is Ctrl+Alt), on a dead key, or
     on auto-repeat (holding a key never runs an action many times).
   - The unit tests in `apps/web/test/shortcuts.test.ts` walk the registry and fail on a
     forbidden key or two live shortcuts with the same keys.
3. Scope: dispatch through `shortcutAllowed(id, placeOf(document.activeElement), dialogOpen())`.
   Shortcuts act from their area (for the chat: the composer, the conversation list, the timeline,
   the page body) and never from another field or while a modal dialog is open. A key that is not
   used keeps its normal effect (do not `preventDefault` it).
4. A shortcut runs the same handler as its button, behind the same disabled check. It never does
   what no button does.
5. A shortcut never throws work away silently (a draft, an attachment, a recording): it does
   nothing instead (`canSwitchConversation`).
6. **Product rule:** a new shortcut never changes who receives a message (for example "Nota
   interna") or who owns a conversation (Assumir, Transferir, Devolver, Resolver) without a
   product decision recorded in `.specs/STATE.md`. A key pressed by mistake there costs more than
   the click it saves.
7. Cover it in `pnpm e2e` (press the real keys in Chromium) and in the unit test.

Today's shortcuts (inbox):

| Group     | Action                      | Keys              | Where                            |
| --------- | --------------------------- | ----------------- | -------------------------------- |
| Mensagem  | Enviar                      | Enter             | message box                      |
| Mensagem  | Nova linha                  | Shift + Enter     | message box                      |
| Mensagem  | Cancelar resposta           | Esc               | chat, while replying             |
| Mensagem  | Anexar arquivo              | Alt + A (⌥A)      | chat                             |
| Mensagem  | Ir para a caixa de mensagem | Alt + M (⌥M)      | chat                             |
| Gravação  | Gravar áudio                | Alt + R (⌥R)      | chat, box empty                  |
| Gravação  | Enviar áudio                | Enter             | focused "Enviar" while recording |
| Gravação  | Cancelar gravação           | Esc               | chat, while recording            |
| Conversas | Próxima / anterior          | Alt + ↓ / Alt + ↑ | inbox, no draft                  |
| Conversas | Atalhos de teclado          | ?                 | inbox, outside text fields       |

## Tooltips

- Use `Tip` from `apps/web/app/keys.tsx` around a button: `<Tip label="Gravar áudio"
  shortcut="record">…</Tip>`. It shows the label and, with `shortcut`, the keys as keycaps from the
  registry (⌥ on a Mac, Alt elsewhere).
- Shows after 400 ms of mouse hover and at once on keyboard focus (`:focus-visible`); never on a
  tap; hides on leave, blur and Esc. Drawn in the top layer (popover), so scroll boxes never cut it.
- The wrapped control keeps its own accessible name and carries `aria-keyshortcuts={ariaKeys(id)}`
  when it has a shortcut. Do not also set a native `title` on it (two tooltips).
- Give a tooltip to icon-only buttons and to the main buttons of a screen; not to every button.
  Buttons with visible text need one only to show a shortcut.
- `Tip` wraps with `display: contents`: a CSS rule written as `.parent > button` must also match
  `.parent > .tip-anchor > button`.
