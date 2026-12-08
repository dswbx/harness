# Tasks on the canvas plan

Status: accepted (2026-12-04), option B: dependency lines are made from `task.deps`, not saved in the board. Unresolved questions at the end use the suggested answers until decided. ADR 0041 (Tasks on the canvas) and the glossary entries must exist before step 2 merges.

**Directories:**
- `packages/frontend-canvas`: `doc/` (schema, parse, undo, fixture), `board/` (flow, new `deps.ts`), `elements/` (new `TaskNode.tsx`, `DepEdge.tsx`), `view/` (BoardView, Toolbar, new `TaskPicker.tsx`, gestures, keys), `side/` (new `TaskSide.tsx`), `agent/` (edit, get, StaticBoard), `tools.ts`, `instructions.md`, `manifest.json` (generated).
- `packages/api`: `contract/frontend.ts` (one new View prop and one Frontend slot), mock data.
- `packages/frontend-chat`: `index.ts` only (lends `TaskDetail`).
- `app/src/platform`: `frontends.ts`, `ViewHost.tsx` (pass the lent `TaskDetail` to the View).
- `docs/`: ADR 0041, GLOSSARY, this plan.

Design: canvas https://claude.ai/artifact/VmDEo27prCvmLdHfdwSBLj. Its artboards:
- Board: task cards, solid "blocks" lines, dashed "follow-up" lines, a plain arrow, "+1 not on board", a deleted task.
- Task panel: double-click opens the task detail on the right.
- Task card: anatomy, what `canvas.json` saves, five states.
- Draw a dependency: hover, drag, Alt for follow-up, loop refused, change or remove.
- Add tasks: the Task tool popover (new task, search).
- Arrows: option A against option B (chosen).

## Context

Facts from the code (2026-12-04):
- **Tasks are global.** `<data dir>/tasks/<id>/task.json` (ADR 0028). A task has `deps: [{ id, kind: "blocks" | "follow_up" }]`, saved only on the task that waits (ADR 0029). The core refuses loops, self and missing ids (`crates/harness-core/src/tasks.rs:517`, `check_deps`). `UpdateTask.patch.deps` replaces the whole list. There is no dependency endpoint of its own.
- **Derive helpers** in `packages/api/src/derive/tasks.ts`: `blockedBy`, `blocks`, `followsOf`, `followedBy`, `openBlockers`, `wouldLoop` (line 152).
- **Live task list:** `useTasks(source)` in `packages/api/src/react/hooks.ts:238`, fed by `TasksChanged`. `SessionApi` has all task methods; a task made through it gets this Session as origin.
- **The board is per Session:** `frontend/canvas.json`, version 1, no migrations (`doc/parse.ts`). Unknown element types are kept and drawn as placeholders. New types are additions to version 1 (ADR 0036).
- **Element registry:** `ELEMENT_SCHEMAS` (`doc/schema.ts`), `NODE_TYPE` (`board/flow.ts:13`), `nodeTypes` and `edgeTypes` (`view/BoardView.tsx:52-67`).
- **Arrows** (`elements/ArrowEdge.tsx`, `doc/ops.ts`): ends are `{ element }` or `{ x, y }`. Deleting a bound element makes the end loose. No arrow kind.
- **Undo** (`doc/undo.ts`): steps hold inverse doc ops only, one step per gesture or Turn.
- **Side area:** `ui.side` is `{ kind: "draft" | "pin" }` (`board/uiState.ts:23`).
- **Task detail** is `TaskDetail.tsx` in `frontend-chat` (1,160 lines, plus about 2,000 lines of helpers, and it needs `PanelCtx["host"]`). The canvas must not import `frontend-chat` (ADR 0033, `scripts/boundaries.ts`). Frontends already lend parts to the host (`MarkdownEditor`, `TasksView` in `contract/frontend.ts`).
- **The canvas View** takes only `{ api }` today (`View.tsx:25`). `ViewProps` also offers `onOpenTasks`, `onStartFromTask` and `sessions`.
- **Agent tools** answer in TS (`agent/edit.ts`, `agent/get.ts`, `agent/StaticBoard.tsx`). `FrontendRequestProps` has `api`, so a Request can read the task list.

## Decisions

1. **Task card element.** `{ ...base, type: "task", taskId }`. The board saves only the box. Title, status, priority, excerpt, props and due date come from the live task list.
2. **One card per task per board.** Paste or "add existing" of a task already on the board selects its card. A file with two cards for one task (an old file, a bad Agent edit) still loads; lines go to the first card.
3. **Deleting a card never deletes the task.** A card whose task is gone shows "Deleted task · t39" (move, resize, delete only).
4. **Dependency lines are derived (option B).** `depEdges(doc, tasks)` gives one line A → B for each `{ id: A }` in `B.deps` where both have a card. Lines are React Flow edges of type `dep`, not doc elements. Solid for `blocks`, dashed for `follow_up`. A → B means "B waits on A".
5. **Changes go to the task store.** Drag, Alt-drag, the line toolbar and Delete call `api.updateTask(B, { deps })` with the new full list (last write wins, ADR 0028). The board shows the change when `TasksChanged` comes back, not before.
6. **Plain arrows stay as they are.** The arrow tool between two task cards makes a dependency. With Alt held it makes a plain arrow.
7. **Undo covers dependency changes.** An undo step can hold task effects next to doc ops. Undo sets the old `deps` again.
8. **Task panel is lent by chat.** The host passes chat's `TaskDetail` to the canvas View, as it does for `MarkdownEditor`. No move of 3,000 lines in v1.
9. **The Agent changes dependencies only with `task_update`** (the `ensure_own` rule stays). `canvas_edit` places task cards; it does not change tasks.

## Steps

Each step is one PR with its tests. Run `bun run lint`, `bun run typecheck` and `bun run test` (plus `bun run check:rust` and `bun run check:generated` when Rust changed) before each merge.

### 1. Task card element

- `doc/schema.ts`: add `task` to `ELEMENT_SCHEMAS` with `taskId` (string, `t<n>`).
- `doc/fixtures/v1-tasks.json` and a parse test: it loads, and a file with no task cards is unchanged.
- `board/flow.ts` and `view/BoardView.tsx`: `NODE_TYPE.task = "task"`, register `TaskNode`.
- `View.tsx`: one `useTasks` for the board, given to nodes through a `BoardTasks` context (a `Map` by id).
- `elements/TaskNode.tsx`: status button (kit `StatusMenu`), id, priority chip, title, excerpt, chips ("waits on N" from `openBlockers`, props, due). Done: title struck, card dimmed. Small card: title only. Missing task: the deleted state. Status and priority changes call `api.updateTask`.
- `board/clipboard.ts`: paste of a task card whose `taskId` is already on the board selects that card (decision 2).
- Tests: node states with a mock task list, paste rule.

### 2. Dependency lines (read only)

- `board/deps.ts`: `depEdges(doc, tasks)`, a pure function. Tests: both kinds, a dep to a task with no card (no line), a deleted task, two cards for one task.
- `board/flow.ts`: add the dep edges to the React Flow edges. Ids are `dep:<A>><B>`, so they never clash with element ids.
- `elements/DepEdge.tsx`: bound ends at the card edges, auto route, an arrow head, dashed for `follow_up`. Drawn under the cards.
- `TaskNode`: "+N not on board" button when a task has deps whose tasks have no card. A click adds those cards to the left of the card (one undo step).
- ADR 0041 and GLOSSARY ("Task Card", "Dependency Line") in this PR.

### 3. Draw and edit dependencies

- `TaskNode`: a connect handle on the right edge on hover.
- `view/useBoardGestures.tsx`: drag from the handle. Targets are task cards only. `wouldLoop(tasks, from, to)` marks a loop target red; drop there does nothing. Alt held at drop makes `follow_up`. Drop on empty board does nothing.
- The arrow tool: when both ends land on task cards and Alt is not held, make a dependency instead of an arrow element.
- Line selection: a selected dep line lives in `ui` state (not doc selection). A small toolbar: Blocks, Follow-up, Remove. Delete and Backspace remove (`view/useBoardKeys.ts`).
- An error from `updateTask` (a loop made in another window, a deleted task) shows as a toast; nothing else changes.
- Tests: gesture test for drop, loop and Alt; keys test for Delete on a line.

### 4. Undo for dependency changes

- `doc/undo.ts`: `Step` gets `effects?: TaskEffect[]` with `TaskEffect = { taskId, before: TaskDep[], after: TaskDep[] }`. Undo applies `before`, redo applies `after`.
- `store.ts`: run effects through `api.updateTask` after the doc ops. A refused effect (loop, missing task) drops the step and shows a toast.
- A gesture that adds cards and a dependency together ("+N not on board", arrow tool) is one step.
- Tests: undo and redo with effects, a refused effect.

### 5. Task panel

- `packages/api/src/contract/frontend.ts`: Frontend slot `TaskDetail?: ComponentType<TaskDetailProps>` and View prop `TaskDetail?` with the same props. `TaskDetailProps = { api, id, onOpen, onClose, onOpenTasks?, onStartFromTask?, onOpenSession?, sessions?, onPlaceTask?, placed? }`: the View passes on its `api` and the host links it got (a Frontend's export has no app client to build them from).
- `packages/frontend-chat/src/index.ts`: lend `features/tasks/LentTaskDetail.tsx`, a wrapper around `TaskDetail` that builds the task list (`useTasks`), `host` and the Session map from the props, inside `OpenSession`.
- `app/src/platform/frontends.ts`: `taskDetail()`. `ViewHost.tsx`: pass it to every View (it already passed `onOpenTasks`, `onStartFromTask`, `sessions`, `onOpenSession`).
- `board/uiState.ts`: `SideOpen` gains `{ kind: "task"; id: string }`. `side/TaskSide.tsx` shows the lent `TaskDetail` in the side area (440 px). Without it: status, priority and "Open in All tasks" (`onOpenTasks`).
- Double-click or Enter on a task card opens it. Escape or a click on the board closes it. Opening a pin chat replaces it.
- "Add to board" next to a dependency in the panel needs the board: the wrapper takes an optional `onPlaceTask(id)` and `placed` (tasks with a card). The canvas passes them while the open task has a card; chat does not.
- Done (2026-12-04). The browser mock already had every task command the panel calls.

### 6. Add tasks to the board

- `view/Toolbar.tsx`: a Task tool. `view/TaskPicker.tsx`: a popover with "New task" (title field, Enter creates the task with `api.createTask`, then its card at the view center) and "Add existing" (search by title or `t12`, tasks on the board marked "on board").
- Tests: create and add, the "on board" case.
- Done (2026-12-04). Shortcut X. A card on the same spot goes a step down right. A new task's card waits for the task list, so it does not show as deleted. Two fixes with it: cards placed off screen ("+N not on board", the panel's Add to board, an "on board" pick) pan the view to them (`panToShow`, `Board.reveal`); Escape inside the task panel closes it unless a menu or field in it took the Escape.

### 7. Agent tools

- `tools.ts`: `create` takes type `task` with `taskId`. `agent/edit.ts` refuses an id that is not in the task list and a task that already has a card (it answers with that card's id).
- `agent/get.ts`: a task card gives `taskId`, `title`, `status`, `waitsOn`. The answer gets `deps: [{ from, to, kind }]` with card ids.
- `agent/StaticBoard.tsx`: `canvas_view` draws task cards and dep lines.
- `instructions.md`: tasks go on the board as cards; to link tasks use `task_update` deps; the board draws the lines.
- `bun run gen-manifests`. Tests in `agent/create.test.ts`, `agent/get.test.ts`.
- Done (2026-12-04). A create for a task with a card makes nothing: its `ref` names that card and the answer gives `existing` (task id to card id). `waitsOn` is the ids of the open blockers; a card whose task is gone gets `deleted`. The task list is read once per request: in `canvas_edit` only when an op makes a task card, in `canvas_get` and `canvas_view` only when the board has one.

## Not in v1

- Auto-layout of task cards (ADR 0029 graph layout).
- Drag a task from another window (the All tasks view) onto the board.
- Moving `TaskDetail` to `frontend-kit`.
- Turning old plain arrows between task cards into dependencies.
- A parent (Topic) for a task made on the board.
- Labels or custom bends on dependency lines.

## Unresolved questions

- Task panel: lend `TaskDetail` from chat, or move it to the kit? Suggestion: lend in v1.
- Same task twice on one board? Suggestion: no, paste selects the existing card.
- Arrow tool between two task cards makes a dependency? Suggestion: yes, Alt for a plain arrow.
- New task from the board: give it a parent? Suggestion: no.
- Auto-layout button? Suggestion: later.
