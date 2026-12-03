# Selectable text: native by default, copy what a user wants

The Harness should feel like a native app. In a web page every word can be selected; in a native app a drag over a row, a label or a button selects nothing. But the user must still be able to copy what is worth copying: a message, a path, an error, a command, a branch name. This issue keeps coming back (a sweep fixed it once; the ⌘K overlay broke it again: a drag or ⌘A selected the whole dialog, headings and key hints included).

**Decision:** text is not selectable unless it is content. Content opts in. Chrome never does.

Example: in the ⌘K overlay, a drag over the list selects nothing. In the preview, the user can select the Session title, the folder path and the text of a message, but not the labels "Agent", "Folder", "You" or the footer hints.

## Rules

1. **Default: not selectable.** `body` is `user-select: none` (`packages/ui/src/styles.css`). Padding, rows, headers, labels, badges, icons, key hints and handles stay out of every selection.
2. **Content opts in.** Selectable by default:
   - fields (`input`, `textarea`, `contenteditable`);
   - rendered Markdown (`.typeset`: messages, plans, notes) and code (`pre`);
   - text in a `[role="dialog"]` (popovers, hover cards, confirm and error dialogs), since such text is usually read and copied.

   Anywhere else, a value a user may want to copy gets `select-text`: titles, paths, ids, branch and PR names, error text, log lines, message bodies.
3. **Controls never.** `button`, `summary` and the roles `button`, `menuitem`, `option` and `tab` are `user-select: none`, also inside selectable text, so a selection never picks up a control's label.
4. **Pickers are chrome.** A dialog that is a list to pick from (the ⌘K overlay: `CommandDialog`) is `select-none` as a whole, like a native menu. Copyable content inside it (its preview) opts back in with `select-text`, value by value, not label by label.
5. **Label and value apart.** In a label/value pair (`dt`/`dd`, "You" over a message), only the value is selectable, so a copy gives just the value.
6. **Copy without selecting.** For a value inside a row (a Session's folder, a hit's path) or a whole message, offer a Copy action (context menu item or a copy button) instead of making the row selectable.

## Checklist for new UI

- Can a user want to copy this text? Yes: put it in content (rule 2) or add `select-text`. No: do nothing.
- Is it a dialog that is mostly a list or controls? Make it `select-none`, then opt values in.
- Drag across the new view and press ⌘A outside a field: the selection must hold only content.

## Consequences

- One more thing to think of in every new view, written down here and in `AGENTS.md`.
- `[role="dialog"]` stays selectable by default, so a new popover is copyable without work. A picker must opt out (rule 4).
- Copy actions (rule 6) are added where rows hold copyable values; they are not all there yet.
