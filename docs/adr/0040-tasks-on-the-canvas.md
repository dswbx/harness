# Tasks on the canvas

Status: accepted (2026-12-04). Plan: `docs/plans/canvas-tasks.md`.

Users plan work on the canvas board (ADR 0033), and their work items are Tasks (ADR 0028) with Dependencies (ADR 0029). Today the two do not meet: a Task on the board is a rectangle with a copied title, and an arrow between two of them means nothing to the task store. The copy goes stale when the Task changes, and a Dependency made in All tasks does not show on the board.

**Decision:** a `task` Element that shows one live Task, and Dependency Lines drawn from the Tasks' `deps`, not saved in the board.

**The `task` element.** `{ ...base, type: "task", taskId }` in the Canvas Document, `taskId` is `t<n>`. The board keeps only the box and the id. Title, status, priority, excerpt, props and due date come from the live task list (`useTasks`, fed by `TasksChanged`), given to the cards through one `BoardTasks` context per board. The card shows the status (a menu), the id, the priority (a menu), the title, the excerpt and chips: "waits on N" (open `blocks` dependencies, `openBlockers`), props and the due date. A done or cancelled Task has its title struck and the card dimmed. A card narrower than 180 px or lower than 76 px shows the title only. Status and priority changes call `updateTask`; the card shows the change when `TasksChanged` comes back, not before.

**One card per task per board.** Paste or duplicate of a card whose Task is already on the board selects that card instead of making a copy; an arrow pasted with it binds to that card. A file with two cards for one Task (an old file, a bad Agent edit) still loads, and Dependency Lines use the first card.

**A card is not the Task.** Deleting a card never deletes the Task. A card whose Task is gone shows "Deleted task · t39" (dashed): it can be moved, resized and deleted, nothing else. While the list loads, a card is not shown as deleted.

**Dependency Lines are derived (option B).** `depEdges(doc, tasks)` (`board/deps.ts`, pure) gives one line A → B for each `{ id: A }` in `B.deps` when both Tasks exist and have a card. A → B means "B waits on A". A line is solid for `blocks` and dashed for `follow_up`, a straight arrow between the card edges, drawn under all Elements. Lines are React Flow edges of type `dep` with ids `dep:<A>><B>`, so they never clash with Element ids. They are not Elements: not in the Canvas Document, not in the element selection, not in `canvas_get`.

Option A (save each Dependency as an arrow in the board) was rejected. The truth would live in two places: a Dependency made in All tasks, by the Agent's `task_update` or in another board would not show, and a deleted arrow would have to delete the Dependency in the task store, or the two disagree. Plain arrows stay as they are: an arrow between two task cards is a drawing, not a Dependency.

**"+N not on board".** A card whose Task has Dependencies on Tasks with no card shows a "+N not on board" chip. A click adds those cards in one column to the left of the card, in the first column that covers no Element, as one undo step.

**No version bump.** A new Element type is an addition to version 1 (as ADR 0036): every version 1 file still loads (a fixture test, `doc/fixtures/v1-tasks.json`), and a file with no task cards is unchanged. An older build that opens a file with a task card keeps it as an unknown Element (a placeholder it can move, resize and delete).

**Draw and edit Dependencies.** Each change calls `updateTask(B, { deps })` with the full new list (last write wins, ADR 0028); the board shows it when `TasksChanged` comes back. The board never writes Dependencies itself; the core still refuses loops, and a refusal shows as a board notice.
- A card has a connect handle on its right edge (on hover). A drag from it to another task card makes that task wait on this one: `blocks`, or `follow_up` with Alt held at the drop. A target that would make a loop (`wouldLoop`) is outlined red and a drop there does nothing; a valid target is outlined blue. A drop on the empty board or on the card itself does nothing. A drop where the Dependency exists with the other kind changes its kind.
- The arrow tool from one task card to another makes a `blocks` Dependency, not an arrow. With Alt held at release it makes a plain arrow.
- A click on a line selects it. The selected line lives in the board's ui state (`depLine`), not in the element selection: selecting a line clears the element selection, and selecting elements (or a click on the empty board, or Escape) clears the line. The selected line is drawn in the selection color with a small toolbar at its middle: Blocks, Follow-up, Remove. Delete and Backspace remove it.

**Undo covers Dependency changes.** An undo step can hold task effects (`{ taskId, before, after }`) next to its doc ops: undo sets `before` again, redo `after`, through `updateTask`, after the doc ops. Effects join the step once the task store took them; steps merged by key keep one effect per task (`before` of the first, `after` of the last). An undo or redo the task store refuses (the task was deleted, a loop made elsewhere) drops the step and shows a notice. A gesture that places cards and changes Dependencies is one step (same undo key). The Agent's `task_update` changes are not in the board's undo.

**The task panel.** A double-click on a task card, or Enter on one selected card, opens the Task in full in the side area (`ui.side` is `{ kind: "task", id }`, a task id): a card 440 px wide at the board's right, left of the Master Chat when that takes the right side. It is one of the side area's kinds: opening a side chat replaces it, and it replaces a side chat. Escape (focus on the board) or a click on the empty board closes it; a click on a card does not. It closes once its Task is deleted (not while the list loads).
- The full panel is chat's `TaskDetail`, lent through the host as chat lends `MarkdownEditor`: `Frontend.TaskDetail` and the View prop `TaskDetail`, both `ComponentType<TaskDetailProps>` (`contract/frontend.ts`). The canvas does not import chat (ADR 0033). The View passes on `api` and what the host gave it (`onOpenTasks`, `onStartFromTask`, `onOpenSession`, `sessions`); chat's wrapper (`LentTaskDetail`) builds the task list, its host links and the Session titles from them. A link in the panel (parent, subtask, dependency) shows that Task in the panel.
- `onPlaceTask` and `placed` (the Tasks with a card): each dependency row whose Task has no card gets "Add to board", which places its card left of the open Task's card (`placeLeftOf`, one undo step) and selects it. Only while the open Task has a card on this board. Chat's own task views pass neither.
- Without a lent `TaskDetail` the panel shows the title, status and priority menus and "Open in All tasks".

**Later steps of the plan.** These are decided here and come in their own PRs:
- A Task tool to add a new or existing Task to the board.
- Agent parity (ADR 0039): `canvas_edit` places task cards (it refuses a missing Task and a second card), `canvas_get` and `canvas_view` show them and their lines. The Agent changes Dependencies only with `task_update`, so the `ensure_own` rule (ADR 0028) stays. Until that step, the Agent sees a task card as an Element with its `taskId`, and `canvas_view` draws it as a placeholder.

**Consequences.** A board shows the same truth as All tasks, also after a change in another window or by the Agent. A Dependency to a Task with no card has no line, so a board can hide part of a chain; "+N not on board" shows that there is more. The Finder lists a card as "Task t12" and finds it by its id, not by its title (it does not read the task list).
