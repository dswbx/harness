# Tasks on the canvas

Status: accepted (2026-12-04). Plan: `docs/plans/canvas-tasks.md`.

Users plan work on the canvas board (ADR 0033), and their work items are Tasks (ADR 0028) with Dependencies (ADR 0029). Today the two do not meet: a Task on the board is a rectangle with a copied title, and an arrow between two of them means nothing to the task store. The copy goes stale when the Task changes, and a Dependency made in All tasks does not show on the board.

**Decision:** a `task` Element that shows one live Task, and Dependency Lines drawn from the Tasks' `deps`, not saved in the board.

**The `task` element.** `{ ...base, type: "task", taskId }` in the Canvas Document, `taskId` is `t<n>`. The board keeps only the box and the id. Title, status, priority, excerpt, props and due date come from the live task list (`useTasks`, fed by `TasksChanged`), given to the cards through one `BoardTasks` context per board. The card shows the status (a menu), the id, the priority (a menu), the title, the excerpt and chips: "waits on N" (open `blocks` dependencies, `openBlockers`), props and the due date. A done or cancelled Task has its title struck and the card dimmed. A card narrower than 180 px or lower than 76 px shows the title only. Status and priority changes call `updateTask`; the card shows the change when `TasksChanged` comes back, not before.

**One card per task per board.** Paste or duplicate of a card whose Task is already on the board selects that card instead of making a copy; an arrow pasted with it binds to that card. A file with two cards for one Task (an old file, a bad Agent edit) still loads, and Dependency Lines use the first card.

**A card is not the Task.** Deleting a card never deletes the Task. A card whose Task is gone shows "Deleted task · t39" (dashed): it can be moved, resized and deleted, nothing else. While the list loads, a card is not shown as deleted.

**Dependency Lines are derived (option B).** `depEdges(doc, tasks)` (`board/deps.ts`, pure) gives one line A → B for each `{ id: A }` in `B.deps` when both Tasks exist and have a card. A → B means "B waits on A". A line is solid for `blocks` and dashed for `follow_up`, a straight arrow between the card edges, drawn under all Elements. Lines are React Flow edges of type `dep` with ids `dep:<A>><B>`, so they never clash with Element ids. They are not Elements: not in the Canvas Document, not selectable, not in `canvas_get`.

Option A (save each Dependency as an arrow in the board) was rejected. The truth would live in two places: a Dependency made in All tasks, by the Agent's `task_update` or in another board would not show, and a deleted arrow would have to delete the Dependency in the task store, or the two disagree. Plain arrows stay as they are: an arrow between two task cards is a drawing, not a Dependency.

**"+N not on board".** A card whose Task has Dependencies on Tasks with no card shows a "+N not on board" chip. A click adds those cards in one column to the left of the card, in the first column that covers no Element, as one undo step.

**No version bump.** A new Element type is an addition to version 1 (as ADR 0036): every version 1 file still loads (a fixture test, `doc/fixtures/v1-tasks.json`), and a file with no task cards is unchanged. An older build that opens a file with a task card keeps it as an unknown Element (a placeholder it can move, resize and delete).

**Later steps of the plan.** These are decided here and come in their own PRs:
- Draw and edit a Dependency on the board: drag from a card's handle (Alt: `follow_up`), a line toolbar, Delete. Each change calls `updateTask(B, { deps })` with the full new list (last write wins, ADR 0028). The board never writes Dependencies itself; the core still refuses loops.
- Undo covers Dependency changes: an undo step can hold task effects (`{ taskId, before, after }`) next to its doc ops.
- The task panel: chat lends its `TaskDetail` to the canvas View through the host, as it lends `MarkdownEditor`. The canvas does not import chat (ADR 0033).
- A Task tool to add a new or existing Task to the board.
- Agent parity (ADR 0039): `canvas_edit` places task cards (it refuses a missing Task and a second card), `canvas_get` and `canvas_view` show them and their lines. The Agent changes Dependencies only with `task_update`, so the `ensure_own` rule (ADR 0028) stays. Until that step, the Agent sees a task card as an Element with its `taskId`, and `canvas_view` draws it as a placeholder.

**Consequences.** A board shows the same truth as All tasks, also after a change in another window or by the Agent. A Dependency to a Task with no card has no line, so a board can hide part of a chain; "+N not on board" shows that there is more. The Finder lists a card as "Task t12" and finds it by its id, not by its title (it does not read the task list).
