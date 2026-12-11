# No layout shift when a control changes state

Status: accepted (2026-12-11).

A control that changes state must not move the content around it. A layout shift makes the page jump under the pointer: the user aims at a row, the row moves, the click lands on something else. It also looks broken. Most shifts are easy to avoid, so we avoid them by default.

Example of the bug: in Settings > Quick overlay, the idle shortcut field had a hint plus a "Reset" link under it, which wrapped to two lines. While recording, the hint was one line and the link was gone. Each click on the field moved "Opens" and everything below it up and down by one line.

**Decision:** a state change inside a control keeps the control's size. Space for parts that come and go is reserved, not added.

## Rules

1. **Same box in every state.** Idle, hover, focus, recording, loading, selected, saved: the control keeps its width and height. Swap content inside a fixed box, do not add or remove rows.
2. **Hide, do not unmount.** A part that shows only in some states (a "Reset" link, a "Saved." note, a spinner, an icon) stays rendered and uses `invisible` (or `opacity-0`, with `aria-hidden` / `inert` if it is focusable) when it does not apply.
3. **One slot for messages that swap.** Hint, status and validation text for one control share one slot. A new message replaces the old one; it is not added below it. Keep the texts short enough that the slot stays one line at the control's normal width.
4. **Highlights do not change size.** Focus and active states use `ring` / `box-shadow` or a border color change, never a wider border, more padding or a bolder font that changes text width.
5. **Placeholders keep the size of the content.** A loading state renders a box with the height of what will replace it (a skeleton, a fixed `min-h`), not nothing.
6. **Labels that switch keep their width** when they sit in a row with other content: give the slot a fixed or minimum width, or put it at the end of the row.

## Allowed

- Content the user opened on purpose may push content down: an expanded section, a new list row, a dialog, a long error that does not fit the slot (rule 3 still applies: it replaces the hint).
- Changes in a part of the screen the user is not pointing at, such as a list that streams new items in at the bottom.

## Checking

When you build or review a control with more than one state, go through each state and compare the control's box. In the browser preview, `getBoundingClientRect()` of the next element below the control must not change between states.
