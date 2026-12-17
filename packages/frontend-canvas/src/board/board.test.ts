import {
   createSessionApi,
   HarnessClient,
   type Task,
   type TaskDep,
   type TaskSummary,
} from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFrame } from "../doc/frames";
import { DEFAULT_STYLE, styleOf } from "../doc/look";
import { makeArrow, makeBrace, makeIcon, makeNote, makeShape, makeTaskCard } from "../doc/make";
import type { ArrowElement, CanvasDoc, CanvasElement } from "../doc/schema";
import { CanvasStore } from "../store";
import { ELEMENT_MENU } from "../view/menu";
import { Board, measuredOps, newGestureKey } from "./board";
import type { CameraTarget } from "./camera";
import { depsNotOnBoard } from "./deps";
import { boardTasks } from "./tasks";

let store: CanvasStore;
let board: Board;

beforeEach(async () => {
   const mock = new MockTransport([], []);
   const sid = await new HarnessClient(mock).createSession({
      folder: "/tmp/trips",
      agentId: "codex",
      frontendId: "canvas",
   });
   vi.useFakeTimers();
   store = new CanvasStore(createSessionApi(mock, sid));
   await store.load();
   board = new Board(store);
});

afterEach(() => {
   board.dispose();
   store.dispose();
   vi.useRealTimers();
});

const box = { x: 0, y: 0, w: 100, h: 80 };
const add = (el: CanvasElement) => board.apply([{ op: "create", element: el }]);
const els = () => store.getSnapshot().doc.elements;

/** A camera on `visible` (canvas px) for the board (`frame` null) or a subcanvas; records reveals. */
const fakeCamera = (frame: string | null, visible = { x: 0, y: 0, w: 1000, h: 800 }) => {
   const revealed: string[][] = [];
   const target: CameraTarget = {
      frame,
      center: () => ({ x: visible.x + visible.w / 2, y: visible.y + visible.h / 2 }),
      visible: () => visible,
      fit: vi.fn(),
      zoom100: vi.fn(),
      reveal: (ids) => revealed.push([...ids]),
   };
   const off = board.pushCamera(target);
   return { target, revealed, off };
};

describe("Hide from board", () => {
   const entry = ELEMENT_MENU.find((e) => e.id === "hide-from-board")!;
   it("shown for a selection with a task card; removes task cards only, one undo step; badge returns", () => {
      const t = (id: string, deps: TaskDep[] = []) => ({ id, deps }) as unknown as TaskSummary;
      board.tasks = boardTasks([t("t1"), t("t2", [{ id: "t1", kind: "blocks" }])], async () => {});
      const a = makeTaskCard("t1", 0, 0);
      const b = makeTaskCard("t2", 400, 0);
      const note = makeNote("n.md", { x: 0, y: 300 });
      add(a);
      add(b);
      add(note);
      board.select([note.id]);
      expect(entry.when!(board)).toBe(false);
      board.select([a.id, note.id]);
      expect(entry.when!(board)).toBe(true);
      expect(depsNotOnBoard(board.doc(), board.tasks.byId!, "t2")).toEqual([]);
      entry.run(board);
      expect(
         els()
            .map((e) => e.id)
            .sort(),
      ).toEqual([b.id, note.id].sort());
      expect(depsNotOnBoard(board.doc(), board.tasks.byId!, "t2")).toEqual(["t1"]);
      board.undo();
      expect(els().map((e) => e.id)).toContain(a.id);
      expect(depsNotOnBoard(board.doc(), board.tasks.byId!, "t2")).toEqual([]);
   });
});

describe("Reset size", () => {
   const entry = ELEMENT_MENU.find((e) => e.id === "reset-size")!;
   it("is shown only for a selection with a resized task card; runs as one undo step", () => {
      const card = makeTaskCard("t1", 40, 50);
      const other = makeTaskCard("t2", 400, 50);
      add(card);
      add({ ...other, w: 400, h: 48 });
      board.select([card.id]);
      expect(entry.when!(board)).toBe(false);
      board.select([card.id, other.id]);
      expect(entry.when!(board)).toBe(true);
      const before = els().length;
      entry.run(board);
      expect(els().find((e) => e.id === other.id)).toMatchObject({ x: 400, y: 50, w: 240, h: 64 });
      expect(entry.when!(board)).toBe(false);
      board.undo();
      expect(els().find((e) => e.id === other.id)).toMatchObject({ w: 400, h: 48 });
      expect(els()).toHaveLength(before);
   });
   it("is hidden for a resized non-task element", () => {
      const r = makeShape("rect", { x: 0, y: 0, w: 50, h: 50 }, DEFAULT_STYLE);
      add(r);
      board.select([r.id]);
      expect(entry.when!(board)).toBe(false);
   });
});

describe("Board", () => {
   it("+N not on board: the cards are added left of the card as one undo step, and selected", () => {
      const card = makeTaskCard("t1", 400, 0);
      add(card);
      board.placeTaskCards(card.id, ["t2", "t3"]);
      const added = els().filter((e) => e.id !== card.id);
      expect(added.map((e) => (e.type === "task" ? e.taskId : null))).toEqual(["t2", "t3"]);
      expect(added.every((e) => e.x + e.w < card.x)).toBe(true);
      expect(board.ui.get().selection).toEqual(added.map((e) => e.id));
      board.undo();
      expect(els().map((e) => e.id)).toEqual([card.id]);
   });

   it("cards placed next to a card are revealed: the view pans to them when off screen", () => {
      const { revealed } = fakeCamera(null);
      const card = makeTaskCard("t1", 400, 0);
      add(card);
      board.placeTaskCards(card.id, ["t2"]);
      const added = els().find((e) => e.type === "task" && e.taskId === "t2");
      expect(revealed).toEqual([[added?.id]]);
      // The panel's Add to board of a task with a card shows that card.
      board.openTask("t1");
      board.placeTask("t2");
      expect(revealed).toEqual([[added?.id], [added?.id]]);
   });

   it("Task tool, add existing: a card centered on the point, selected, one undo step; a task on the board selects its card", () => {
      const { revealed } = fakeCamera(null);
      board.ui.set({ taskPicker: true, tool: "rect" });
      const id = board.addTaskCard("t4", { x: 500, y: 300 });
      const card = els().find((e) => e.id === id);
      expect(card).toMatchObject({ type: "task", taskId: "t4", x: 380, y: 268, w: 240, h: 64 });
      expect(board.ui.get()).toMatchObject({ selection: [id], taskPicker: false, tool: "select" });
      expect(revealed).toEqual([]);
      // Already on the board: no second card, its card is selected and shown.
      board.select([]);
      expect(board.addTaskCard("t4", { x: 0, y: 0 })).toBe(id);
      expect(els()).toHaveLength(1);
      expect(board.ui.get().selection).toEqual([id]);
      expect(revealed).toEqual([[id]]);
      // Another task at the same point goes a step down right.
      const nextId = board.addTaskCard("t5", { x: 500, y: 300 });
      const next = els().find((e) => e.id === nextId);
      expect(next).toMatchObject({ x: 404, y: 292 });
      board.undo();
      board.undo();
      expect(els()).toHaveLength(0);
   });

   it("Task tool, new task: makes the task (this Session is its origin), then its card", async () => {
      vi.useRealTimers();
      const off = store.api.taskStore.subscribe(() => {});
      const id = await board.createTaskCard("Pack the stove", { x: 0, y: 0 });
      const card = els().find((e) => e.id === id);
      expect(card?.type === "task" && card.taskId).toMatch(/^t\d+$/);
      const taskId = card?.type === "task" ? card.taskId : "";
      const task = (await store.api.listTasks()).find((t) => t.id === taskId);
      expect(task).toMatchObject({
         title: "Pack the stove",
         origin_session_id: store.api.sessionId,
      });
      // The card waited for the task list: it does not show as deleted.
      expect(store.api.taskStore.peek()?.some((t) => t.id === taskId)).toBe(true);
      expect(board.ui.get().selection).toEqual([id]);
      off();
   });

   it("task panel: a task card opens it, a pin chat replaces it and it replaces a pin chat", () => {
      const card = makeTaskCard("t1", 0, 0);
      const rect = makeShape("rect", box, DEFAULT_STYLE);
      add(card);
      add(rect);
      expect(board.openTaskCard(rect.id)).toBe(false);
      expect(board.ui.get().side).toBeNull();
      expect(board.openTaskCard(card.id)).toBe(true);
      expect(board.ui.get().side).toEqual({ kind: "task", id: "t1" });
      board.openPin("p1");
      expect(board.ui.get().side).toEqual({ kind: "pin", id: "p1" });
      board.openTask("t2");
      expect(board.ui.get().side).toEqual({ kind: "task", id: "t2" });
      board.closeSide();
      expect(board.ui.get().side).toBeNull();
   });

   it("task panel Add to board: a card left of the open task's card (one undo step); a placed task is selected", () => {
      const card = makeTaskCard("t1", 400, 0);
      const other = makeTaskCard("t5", 800, 0);
      add(card);
      add(other);
      board.openTask("t1");
      board.placeTask("t2");
      const added = els().find((e) => e.type === "task" && e.taskId === "t2");
      expect(added && added.x + added.w < card.x).toBe(true);
      expect(board.ui.get().selection).toEqual([added?.id]);
      board.placeTask("t5");
      expect(board.ui.get().selection).toEqual([other.id]);
      expect(els()).toHaveLength(3);
      board.undo();
      expect(els().map((e) => e.id)).toEqual([card.id, other.id]);
      // The open task has no card: nothing to place next to.
      board.openTask("t9");
      board.placeTask("t3");
      expect(els()).toHaveLength(2);
   });

   it("a selected Dependency Line: kind change and Remove go to the task store, selection is either line or elements", async () => {
      const calls: [string, unknown][] = [];
      const deps = new Map<string, TaskDep[]>([["t2", [{ id: "t1", kind: "blocks" }]]]);
      const s2 = new CanvasStore({
         ...store.api,
         readTask: async (id) => ({ id, deps: deps.get(id) ?? [] }) as Task,
         updateTask: async (id, patch) => {
            calls.push([id, patch.deps]);
            deps.set(id, patch.deps ?? []);
            return {} as Task;
         },
      } as typeof store.api);
      await s2.load();
      const b = new Board(s2);
      b.tasks = boardTasks(
         [
            { id: "t1", deps: [] } as unknown as TaskSummary,
            {
               id: "t2",
               deps: [{ id: "t1", kind: "blocks" }],
            } as unknown as TaskSummary,
         ],
         async () => {},
      );
      b.ui.set({ selection: ["x"] });
      b.selectDepLine("dep:t1>t2");
      expect(b.ui.get()).toMatchObject({ depLine: "dep:t1>t2", selection: [] });
      b.setDepLineKind("blocks"); // Already blocks: no change.
      b.setDepLineKind("follow_up");
      await vi.waitFor(() => expect(calls).toEqual([["t2", [{ id: "t1", kind: "follow_up" }]]]));
      b.removeDepLine();
      await vi.waitFor(() => expect(calls.at(-1)).toEqual(["t2", []]));
      expect(b.ui.get().depLine).toBeNull();
      b.selectDepLine("dep:t1>t2");
      b.select(["x"]);
      expect(b.ui.get().depLine).toBeNull();
      b.dispose();
      s2.dispose();
   });

   it("a new text left empty is removed and leaves no undo step", () => {
      const text = makeShape("text", box, DEFAULT_STYLE);
      const key = newGestureKey("create");
      board.apply([{ op: "create", element: text }], { undoKey: key });
      board.startEditing(text.id, { key, created: true });
      board.stopEditing();
      expect(els()).toEqual([]);
      expect(store.getSnapshot().canUndo).toBe(false);
   });

   it("an existing text emptied is removed in its edit's undo step", () => {
      const text = { ...makeShape("text", box, DEFAULT_STYLE), text: "Tent" } as CanvasElement;
      add(text);
      board.startEditing(text.id);
      board.setText(text.id, "text", "");
      board.stopEditing();
      expect(els()).toEqual([]);
      board.undo();
      expect(els()).toMatchObject([{ id: text.id, text: "Tent" }]);
   });

   it("typing in one edit is one undo step", () => {
      const r = makeShape("rect", box, DEFAULT_STYLE);
      add(r);
      board.startEditing(r.id);
      for (const label of ["M", "Ma", "Map"]) board.setText(r.id, "label", label);
      board.stopEditing();
      board.undo();
      expect(els()[0]).toMatchObject({ label: "" });
   });

   it("setText drops the runs of an element, and undo brings them back", () => {
      const r = {
         ...makeShape("rect", box, DEFAULT_STYLE),
         label: "Map",
         runs: [{ text: "Map", bold: true }],
      } as CanvasElement;
      add(r);
      board.startEditing(r.id);
      board.setText(r.id, "label", "Maps");
      board.stopEditing();
      expect(els()[0]).toMatchObject({ label: "Maps" });
      expect(els()[0]).not.toHaveProperty("runs");
      board.undo();
      expect(els()[0]).toMatchObject({ label: "Map", runs: [{ text: "Map", bold: true }] });
   });

   it("setRich writes the text and runs in one step; no marks removes the runs", () => {
      const r = makeShape("rect", box, DEFAULT_STYLE);
      add(r);
      board.startEditing(r.id);
      board.setRich(r.id, "label", "Map", [{ text: "Ma" }, { text: "p", bold: true }]);
      board.setRich(r.id, "label", "Map!", [
         { text: "Ma" },
         { text: "p", bold: true },
         { text: "!" },
      ]);
      expect(els()[0]).toMatchObject({
         label: "Map!",
         runs: [{ text: "Ma" }, { text: "p", bold: true }, { text: "!" }],
      });
      board.setRich(r.id, "label", "Map!", [{ text: "Map!" }]);
      expect(els()[0]).not.toHaveProperty("runs");
      board.stopEditing();
      board.undo();
      expect(els()[0]).toMatchObject({ label: "" });
      expect(els()[0]).not.toHaveProperty("runs");
   });

   it("setRich keeps a text's bold in weight when all of it is bold", () => {
      const t = { ...makeShape("text", box, DEFAULT_STYLE), text: "ab" } as CanvasElement;
      add(t);
      board.startEditing(t.id);
      board.setRich(t.id, "text", "ab", [{ text: "ab", bold: true }]);
      expect(els()[0]).toMatchObject({ weight: "bold" });
      expect(els()[0]).not.toHaveProperty("runs");
      // Unbolding a word: weight normal, the rest carries bold.
      board.setRich(t.id, "text", "ab", [{ text: "a", bold: true }, { text: "b" }]);
      expect(els()[0]).toMatchObject({
         weight: "normal",
         runs: [{ text: "a", bold: true }, { text: "b" }],
      });
   });

   it("setMarks acts on all text of the selection in one undo step, skipping elements without text", () => {
      const r = {
         ...makeShape("rect", box, DEFAULT_STYLE),
         label: "Map",
         runs: [{ text: "M", italic: true }, { text: "ap" }],
      } as CanvasElement;
      const t = { ...makeShape("text", box, DEFAULT_STYLE), text: "Tent" } as CanvasElement;
      const note = makeNote("n.md", { x: 0, y: 0 });
      add(r);
      add(t);
      add(note);
      board.select([r.id, t.id, note.id]);
      board.setMarks("bold", true);
      expect(els()[0]).toMatchObject({
         runs: [
            { text: "M", italic: true, bold: true },
            { text: "ap", bold: true },
         ],
      });
      expect(els()[1]).toMatchObject({ weight: "bold" });
      board.undo();
      expect(els()[0]).toMatchObject({ runs: [{ text: "M", italic: true }, { text: "ap" }] });
      expect(els()[1]).toMatchObject({ weight: "normal" });
   });

   it("setMarks with nothing to change is no undo step", () => {
      const r = makeShape("rect", box, DEFAULT_STYLE);
      add(r);
      board.select([r.id]);
      const before = store.getSnapshot().doc;
      board.setMarks("bold", false);
      board.setMarks("italic", true);
      expect(store.getSnapshot().doc).toBe(before);
      board.undo();
      expect(els()).toEqual([]);
   });

   it("applies a style to the elements that have it and keeps it as the default", () => {
      const r = makeShape("rect", box, DEFAULT_STYLE);
      const t = makeShape("text", box, DEFAULT_STYLE);
      add(r);
      add(t);
      board.select([r.id, t.id]);
      board.applyStyle({ color: "red", fill: "solid", size: "xl" });
      const [r2, t2] = els();
      expect(r2?.style).toMatchObject({ color: "red", fill: "solid", size: "xl" });
      expect(t2).toMatchObject({ style: { color: "red" }, fontSize: 44 });
      expect(t2?.style.fill).toBeUndefined();
      expect(board.ui.get().style).toMatchObject({ color: "red", fill: "solid", size: "xl" });
   });

   it("duplicate and repeated pastes keep arrows bound and move further each time", () => {
      const r = makeShape("rect", box, DEFAULT_STYLE);
      const e = makeShape("ellipse", { ...box, x: 300 }, DEFAULT_STYLE);
      const a = makeArrow({ element: r.id }, { element: e.id }, DEFAULT_STYLE);
      for (const el of [r, e, a]) add(el);
      board.select([r.id, e.id, a.id]);
      const text = board.copy()!;
      expect(board.paste(text)).toBe(true);
      expect(board.paste(text)).toBe(true);
      const doc: CanvasDoc = store.getSnapshot().doc;
      expect(doc.elements).toHaveLength(9);
      const rects = doc.elements.filter((x) => x.type === "rect").map((x) => x.x);
      expect(rects).toEqual([0, 24, 48]);
      const arrows = doc.elements.filter((x): x is ArrowElement => x.type === "arrow");
      const last = arrows.at(-1)!;
      expect(last.from).toEqual({ element: doc.elements[6]!.id });
      expect(last.to).toEqual({ element: doc.elements[7]!.id });
      // The pasted elements are the selection.
      expect(board.ui.get().selection).toEqual(doc.elements.slice(6).map((x) => x.id));
      expect(board.paste("not board elements")).toBe(false);
   });

   it("cut removes the selection; its first paste goes back in place, the next one moves", () => {
      const r = makeShape("rect", box, DEFAULT_STYLE);
      add(r);
      board.select([r.id]);
      const text = board.cut()!;
      expect(els()).toHaveLength(0);
      expect(board.ui.get().selection).toEqual([]);
      expect(board.paste(text)).toBe(true);
      expect(board.paste(text)).toBe(true);
      expect(els().map((x) => x.x)).toEqual([0, 24]);
      // A copy after the cut pastes moved again.
      board.select([]);
      board.select([els()[0]!.id]);
      expect(board.paste(board.copy()!)).toBe(true);
      expect(els().at(-1)!.x).toBe(24);
      expect(board.cut()).not.toBeNull();
      board.select([]);
      expect(board.cut()).toBeNull();
   });

   it("a pasted or duplicated note gets its own file with a copy of the text, in one undo step", async () => {
      const path = await store.notes.create("# Tents");
      const note = makeNote(path, { x: 0, y: 0 });
      add(note);
      board.select([note.id]);
      board.duplicate();
      await vi.waitFor(() => expect(els()).toHaveLength(2));
      const copy = els()[1] as Extract<CanvasElement, { type: "note" }>;
      expect(copy.path).not.toBe(path);
      await store.notes.load([copy.path]);
      expect(store.notes.text(copy.path)).toBe("# Tents");
      // Editing the copy leaves the original as it was.
      store.notes.edit(copy.path, "# Tarps");
      expect(store.notes.get(path).content).toBe("# Tents");
      expect(board.ui.get().selection).toEqual([copy.id]);
      board.undo();
      expect(els().map((e) => e.id)).toEqual([note.id]);

      board.select([note.id]);
      expect(board.paste(board.copy()!)).toBe(true);
      await vi.waitFor(() => expect(els()).toHaveLength(2));
      expect((els()[1] as typeof copy).path).not.toBe(path);
   });

   it("the menu copies a note's Markdown and file path", async () => {
      const writeText = vi.fn(() => Promise.resolve());
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      const path = await store.notes.create("# Tents");
      const html = await store.notes.create("<p>Lantern</p>", undefined, "html");
      await store.notes.load([path, html]);
      const note = makeNote(path, { x: 0, y: 0 });
      add(note);
      const entry = (id: string) => ELEMENT_MENU.find((e) => e.id === id)!;
      board.select([note.id]);
      expect(entry("copy-markdown").when!(board)).toBe(true);
      entry("copy-markdown").run(board);
      expect(writeText).toHaveBeenLastCalledWith("# Tents");
      entry("copy-path").run(board);
      expect(writeText).toHaveBeenLastCalledWith(store.notes.get(path).abs);
      expect(store.notes.get(path).abs).toMatch(new RegExp(`panels/${path}$`));
      // An html element has its path, not Copy as Markdown.
      const h = { ...note, id: "h1", type: "html", path: html } as CanvasElement;
      add(h);
      board.select([h.id]);
      expect(entry("copy-markdown").when!(board)).toBe(false);
      expect(entry("copy-path").when!(board)).toBe(true);
      vi.unstubAllGlobals();
   });

   it("a duplicated html element gets its own .html file; frame and fit height change it", async () => {
      const path = await store.notes.create("<p>Lantern</p>", undefined, "html");
      const html: CanvasElement = {
         ...makeNote(path, { x: 0, y: 0 }),
         type: "html",
         path,
         fit: "height",
      } as CanvasElement;
      add(html);
      board.select([html.id]);
      expect(board.selectedEmbed()?.id).toBe(html.id);
      board.duplicate();
      await vi.waitFor(() => expect(els()).toHaveLength(2));
      const copy = els()[1] as Extract<CanvasElement, { type: "html" }>;
      expect(copy.path).toMatch(/\.html$/);
      expect(copy.path).not.toBe(path);
      await store.notes.load([copy.path]);
      expect(store.notes.text(copy.path)).toBe("<p>Lantern</p>");

      board.setFrame(html.id, "none");
      expect(els()[0]).toMatchObject({ frame: "none" });
      board.undo();
      expect(els()[0]).not.toHaveProperty("frame");

      // The frame's height, not an undo step; only with fit height.
      const undoable = store.getSnapshot().canUndo;
      board.fitHeight(html.id, 512.4);
      expect(els()[0]).toMatchObject({ h: 512 });
      expect(store.getSnapshot().canUndo).toBe(undoable);
      board.apply([{ op: "update", id: copy.id, patch: { fit: "none" } }]);
      board.fitHeight(copy.id, 90);
      expect(els()[1]).toMatchObject({ h: copy.h });
   });

   it("delete and reorder act on the selection", () => {
      const ids = ["a", "b", "c"].map(() => makeShape("rect", box, DEFAULT_STYLE));
      for (const el of ids) add(el);
      board.select([ids[0]!.id]);
      board.reorder("front");
      expect(els().map((x) => x.id)).toEqual([ids[1]!.id, ids[2]!.id, ids[0]!.id]);
      board.deleteSelection();
      expect(els().map((x) => x.id)).toEqual([ids[1]!.id, ids[2]!.id]);
      expect(board.ui.get().selection).toEqual([]);
   });

   it("writes measured sizes and arrow bounds, not as an undo step", async () => {
      const t = makeShape("text", box, DEFAULT_STYLE);
      add(t);
      const undoSteps = store.getSnapshot().canUndo;
      board.measured(t.id, 120.4, 30);
      await vi.advanceTimersByTimeAsync(500);
      expect(els()[0]?.measured).toEqual({ w: 120.4, h: 30 });
      expect(store.getSnapshot().canUndo).toBe(undoSteps);
      board.undo();
      expect(els()).toEqual([]);
   });
});

describe("measuredOps", () => {
   it("updates only what differs from the document", () => {
      const r = { ...makeShape("text", box, DEFAULT_STYLE), id: "r", w: 100, h: 80 };
      const a = {
         ...makeArrow({ x: 0, y: 200 }, { x: 100, y: 200 }, DEFAULT_STYLE),
         id: "a",
         x: 0,
         y: 200,
         w: 100,
         h: 0,
      };
      const doc: CanvasDoc = { version: 1, elements: [r, a] };
      expect(measuredOps(doc, new Map([["r", { w: 100, h: 80 }]]))).toEqual([]);
      expect(measuredOps(doc, new Map([["r", { w: 100, h: 90 }]]))).toEqual([
         { op: "update", id: "r", patch: { measured: { w: 100, h: 90 } } },
      ]);
      const moved = { ...doc, elements: [r, { ...a, to: { x: 100, y: 260 } }] };
      expect(measuredOps(moved, new Map())).toEqual([
         { op: "update", id: "a", patch: { x: 0, y: 200, w: 100, h: 60 } },
      ]);
   });

   it("a non-text element is w×h: a size it once had is not written, a stale `measured` is healed", () => {
      const r = { ...makeShape("rect", box, DEFAULT_STYLE), id: "r" };
      const doc: CanvasDoc = { version: 1, elements: [r] };
      // e.g. resized to 200, then undone: React Flow reported 200 once, the document is back.
      expect(measuredOps(doc, new Map([["r", { w: 200, h: 200 }]]))).toEqual([]);
      const stale: CanvasDoc = { version: 1, elements: [{ ...r, measured: { w: 200, h: 200 } }] };
      expect(measuredOps(stale, new Map())).toEqual([
         { op: "update", id: "r", patch: { measured: { w: r.w, h: r.h } } },
      ]);
   });
});

describe("Board groups", () => {
   const shape = (x: number) => makeShape("rect", { x, y: 0, w: 100, h: 80 }, DEFAULT_STYLE);
   const groupsOf = (id: string) =>
      (store.getSnapshot().doc.elements.find((e) => e.id === id) as { groups?: string[] }).groups;
   let a: CanvasElement;
   let b: CanvasElement;
   let c: CanvasElement;
   beforeEach(() => {
      [a, b, c] = [shape(0), shape(200), shape(400)] as [
         CanvasElement,
         CanvasElement,
         CanvasElement,
      ];
      for (const e of [a, b, c]) add(e);
   });

   it("⌘G groups the selection in one undo step; a click then selects the whole Group", () => {
      board.select([a.id, b.id]);
      expect(board.canGroup()).toBe(true);
      board.groupSelection();
      expect(groupsOf(a.id)).toHaveLength(1);
      expect(groupsOf(a.id)).toEqual(groupsOf(b.id));
      expect(groupsOf(c.id)).toBeUndefined();
      board.select([c.id]);
      board.select([a.id]);
      expect(board.ui.get().selection).toEqual([a.id, b.id]);
      board.undo();
      expect(groupsOf(a.id)).toBeUndefined();
      expect(groupsOf(b.id)).toBeUndefined();
   });

   it("double-click drills in one level, then reaches the element; elsewhere resets", () => {
      board.select([a.id, b.id]);
      board.groupSelection();
      board.select([a.id, b.id, c.id]);
      board.groupSelection();
      board.select([a.id]);
      expect(board.ui.get().selection).toHaveLength(3);
      // Outer drilled: the inner Group.
      expect(board.drillIn(a.id)).toBe(true);
      expect(board.ui.get().selection).toEqual([a.id, b.id]);
      // Inner drilled: the element itself.
      expect(board.drillIn(a.id)).toBe(true);
      expect(board.ui.get().selection).toEqual([a.id]);
      // Now it is alone: the next double-click edits as before.
      expect(board.drillIn(a.id)).toBe(false);
      // A click on a member keeps the drill, one outside resets it.
      board.select([b.id]);
      expect(board.ui.get().selection).toEqual([b.id]);
      expect(board.ui.get().drill).not.toBeNull();
      board.select([]);
      expect(board.ui.get().drill).toBeNull();
      board.select([b.id]);
      expect(board.ui.get().selection).toHaveLength(3);
   });

   it("⌘⇧G dissolves the shared outermost Group only; delete removes the whole Group", () => {
      board.select([a.id, b.id]);
      board.groupSelection();
      board.select([a.id, b.id, c.id]);
      board.groupSelection();
      board.select([a.id]);
      board.ungroupSelection();
      expect(groupsOf(a.id)).toHaveLength(1);
      expect(groupsOf(c.id)).toBeUndefined();
      board.select([b.id]);
      board.deleteSelection();
      expect(els().map((e) => e.id)).toEqual([c.id]);
   });

   it("a shift-click on a member deselects its whole Group", () => {
      board.select([a.id, b.id]);
      board.groupSelection();
      board.select([a.id, c.id]);
      expect(board.ui.get().selection).toEqual([a.id, b.id, c.id]);
      expect(board.expand([b.id])).toEqual([b.id, a.id]);
   });

   it("setFields changes only the selected elements of the given types", () => {
      const brace = makeBrace({ x: 0, y: 0, w: 28, h: 140 }, DEFAULT_STYLE);
      const icon = makeIcon("server", { x: 100, y: 0, size: 48 }, DEFAULT_STYLE);
      const rect = makeShape("rect", box, DEFAULT_STYLE);
      for (const el of [brace, icon, rect]) add(el);
      board.select([brace.id, icon.id, rect.id]);
      board.setFields(["brace"], { facing: "left" });
      board.setFields(["brace", "icon"], { labelAt: "center" });
      board.setFields(["icon"], { name: "database" });
      const by = (id: string) => els().find((e) => e.id === id) as Record<string, unknown>;
      expect(by(brace.id)).toMatchObject({ facing: "left", labelAt: "center" });
      expect(by(icon.id)).toMatchObject({ name: "database", labelAt: "center" });
      expect(by(rect.id)).not.toHaveProperty("labelAt");
      // Style (color, stroke, label size) reaches braces and icons too.
      board.applyStyle({ color: "red", strokeWidth: "l" });
      expect(by(brace.id).style).toMatchObject({ color: "red", strokeWidth: "l" });
      expect(by(icon.id).style).toMatchObject({ color: "red", strokeWidth: "l" });
   });

   it("removeShapeIcons drops a shape's icon fields; setStyleFields keeps the new-element style", () => {
      const rect = {
         ...makeShape("rect", box, DEFAULT_STYLE),
         icon: "server",
         iconAt: "left" as const,
         iconFill: "semi" as const,
         align: "start" as const,
      };
      const icon = makeIcon("server", { x: 300, y: 0, size: 48 }, DEFAULT_STYLE);
      add(rect);
      add(icon);
      board.select([rect.id, icon.id]);
      board.removeShapeIcons();
      const by = (id: string) => els().find((e) => e.id === id) as Record<string, unknown>;
      for (const k of ["icon", "iconAt", "iconFill"]) expect(by(rect.id)).not.toHaveProperty(k);
      expect(by(rect.id).align).toBe("start");
      board.setStyleFields(["icon"], { fill: "solid" });
      expect(by(icon.id).style).toMatchObject({ fill: "solid" });
      expect(by(rect.id).style).toEqual(rect.style);
      expect(board.ui.get().style.fill).toBe(DEFAULT_STYLE.fill);
   });

   it("frames take color and fill from the style panel, and have no fill by default", () => {
      const frame = makeFrame(box);
      add(frame);
      expect(styleOf(frame).fill).toBe("none");
      board.select([frame.id]);
      board.applyStyle({ color: "blue", fill: "semi", strokeWidth: "l" });
      const style = els().find((e) => e.id === frame.id)?.style;
      expect(style).toEqual({ color: "blue", fill: "semi" });
   });

   it("picking an icon places it centered on the given point, selected, picker closed", () => {
      board.ui.set({ iconPicker: true });
      board.pickIcon("server", { x: 200, y: 100 });
      const icon = els().find((e) => e.type === "icon");
      expect(icon).toMatchObject({ name: "server", x: 176, y: 76, w: 48, h: 48 });
      expect(board.ui.get()).toMatchObject({ tool: "select", iconPicker: false });
      expect(board.ui.get().selection).toEqual([icon!.id]);
   });

   it("place tools: a click centers the default size on the point, a drag takes the box (at least the least size)", () => {
      board.setTool("diff");
      board.placeAt("diff", { x: 300, y: 300 });
      const click = els().find((e) => e.type === "diff");
      expect(click).toMatchObject({ scope: "uncommitted", x: 20, y: 60, w: 560, h: 480 });
      expect(board.ui.get()).toMatchObject({ tool: "select", selection: [click!.id] });
      board.setTool("diff");
      board.placeAt("diff", { x: 0, y: 0 }, { x: 10, y: 20, w: 400, h: 10 });
      const drag = els().filter((e) => e.type === "diff")[1];
      expect(drag).toMatchObject({ x: 10, y: 20, w: 400, h: 44 });
   });

   it("Icon and Task place what their picker armed; nothing when not armed", () => {
      board.ui.set({ iconPicker: true });
      board.armIcon("server");
      expect(board.ui.get()).toMatchObject({
         tool: "icon",
         armed: { icon: "server" },
         iconPicker: false,
      });
      board.placeAt("icon", { x: 0, y: 0 }, { x: 10, y: 10, w: 80, h: 30 });
      expect(els().find((e) => e.type === "icon")).toMatchObject({ x: 10, y: 10, w: 80, h: 80 });
      expect(board.ui.get()).toMatchObject({ tool: "select", armed: null });
      board.setTool("task");
      board.placeAt("task", { x: 0, y: 0 });
      expect(els().filter((e) => e.type === "task")).toHaveLength(0);
      board.armTask("t4");
      expect(board.ui.get()).toMatchObject({ tool: "task", armed: { taskId: "t4" } });
      board.placeAt("task", { x: 500, y: 300 });
      const card = els().find((e) => e.type === "task");
      expect(card).toMatchObject({ taskId: "t4", x: 380, y: 268 });
      // A drag centers the card in the dragged box.
      board.armTask("t5");
      board.placeAt("task", { x: 100, y: 100 }, { x: 100, y: 100, w: 300, h: 200 });
      expect(els().find((e) => e.type === "task" && e.taskId === "t5")).toMatchObject({
         x: 130,
         y: 168,
      });
      // A task with a card: no tool, its card is selected.
      board.armTask("t4");
      expect(board.ui.get()).toMatchObject({ tool: "select", armed: null, selection: [card!.id] });
   });

   it("a diff's scope changes in one undo step; another scope drops the commit", () => {
      board.placeAt("diff", { x: 0, y: 0 });
      const id = els()[0]!.id;
      board.setDiffScope(id, "commit", { sha: "a1b2c3d", title: "a1b2c3d Plant beans" });
      expect(els()[0]).toMatchObject({
         scope: "commit",
         sha: "a1b2c3d",
         title: "a1b2c3d Plant beans",
      });
      board.setDiffScope(id, "all");
      expect(els()[0]).toMatchObject({ scope: "all" });
      expect(els()[0]).not.toHaveProperty("sha");
      board.undo();
      expect(els()[0]).toMatchObject({ scope: "commit", sha: "a1b2c3d" });
   });

   it("a brace and an icon can be edited (label)", () => {
      const icon = makeIcon("server", { x: 0, y: 0, size: 48 }, DEFAULT_STYLE);
      add(icon);
      board.startEditing(icon.id);
      expect(board.ui.get().editing?.id).toBe(icon.id);
      board.setText(icon.id, "label", "API");
      expect(els().find((e) => e.id === icon.id)).toMatchObject({ label: "API" });
   });
});

describe("Board: frame overlay", () => {
   it("in a subcanvas, a copy off its view joins it and moves to the view's middle; wrap is on", () => {
      const f = makeFrame({ x: 0, y: 0, w: 400, h: 300 }, { collapsed: true });
      add(f);
      const m = {
         ...makeShape("rect", { x: 20, y: 20, w: 50, h: 50 }, DEFAULT_STYLE),
         frameId: f.id,
      };
      add(m as CanvasElement);
      fakeCamera(null);
      fakeCamera(f.id, { x: 0, y: 0, w: 400, h: 300 });
      const far = makeShape("rect", { x: 2000, y: 2000, w: 50, h: 50 }, DEFAULT_STYLE);
      board.openFrame(f.id);
      board.apply([{ op: "create", element: far }]);
      expect(els().find((e) => e.id === far.id)).toMatchObject({ frameId: f.id, x: 175, y: 125 });
      board.select([m.id]);
      expect(board.canWrap()).toBe(true);
   });

   it("in a subcanvas, new elements in its view stay; near its edge or with no camera they are not lost", () => {
      const f = makeFrame({ x: 0, y: 0, w: 400, h: 300 }, { collapsed: true });
      add(f);
      board.openFrame(f.id);
      // No subcanvas camera yet (not mounted): placed as made.
      const a = makeShape("rect", { x: 3000, y: 3000, w: 50, h: 50 }, DEFAULT_STYLE);
      board.apply([{ op: "create", element: a }]);
      expect(els().find((e) => e.id === a.id)).toMatchObject({ frameId: f.id, x: 3000 });
      // The camera looks at 1000..2000 x 1000..1800: inside stays, at the edge moves to the middle.
      fakeCamera(f.id, { x: 1000, y: 1000, w: 1000, h: 800 });
      const inside = makeShape("rect", { x: 1200, y: 1200, w: 50, h: 50 }, DEFAULT_STYLE);
      board.apply([{ op: "create", element: inside }]);
      expect(els().find((e) => e.id === inside.id)).toMatchObject({ x: 1200, y: 1200 });
      const edge = makeShape("rect", { x: 1010, y: 1200, w: 50, h: 50 }, DEFAULT_STYLE);
      board.apply([{ op: "create", element: edge }]);
      expect(els().find((e) => e.id === edge.id)).toMatchObject({ x: 1475, y: 1375 });
   });

   it("camera() is the open subcanvas's while it is open, else the board's", () => {
      const f = makeFrame({ x: 0, y: 0, w: 400, h: 300 }, { collapsed: true });
      add(f);
      expect(board.camera()).toBeNull();
      const main = fakeCamera(null);
      const sub = fakeCamera(f.id);
      expect(board.camera()).toBe(main.target);
      board.openFrame(f.id);
      expect(board.camera()).toBe(sub.target);
      board.closeFrame();
      expect(board.camera()).toBe(main.target);
      sub.off();
      board.openFrame(f.id);
      expect(board.camera()).toBe(main.target);
   });

   it("openFrame with focus: the subcanvas camera takes it once; already open, it reveals", () => {
      const f = makeFrame({ x: 0, y: 0, w: 400, h: 300 }, { collapsed: true });
      add(f);
      const m = {
         ...makeShape("rect", { x: 20, y: 20, w: 50, h: 50 }, DEFAULT_STYLE),
         frameId: f.id,
      };
      add(m as CanvasElement);
      board.openFrame(f.id, [m.id]);
      expect(board.takeOpenFocus("other")).toEqual([]);
      expect(board.takeOpenFocus(f.id)).toEqual([m.id]);
      expect(board.takeOpenFocus(f.id)).toEqual([]);
      const sub = fakeCamera(f.id);
      board.openFrame(f.id, [m.id]);
      expect(sub.revealed).toEqual([[m.id]]);
      expect(board.ui.get().openFrame).toBe(f.id);
   });

   it("revealing a board element closes the open subcanvas and pans the board", () => {
      const f = makeFrame({ x: 0, y: 0, w: 400, h: 300 }, { collapsed: true });
      add(f);
      const other = makeShape("rect", { x: 900, y: 0, w: 50, h: 50 }, DEFAULT_STYLE);
      add(other);
      const main = fakeCamera(null);
      const sub = fakeCamera(f.id);
      board.openFrame(f.id);
      board.reveal([other.id]);
      expect(board.ui.get().openFrame).toBeNull();
      expect(sub.revealed).toEqual([]);
      expect(main.revealed).toEqual([[other.id]]);
   });

   it("members hidden by a collapse leave the selection", () => {
      const f = makeFrame({ x: 0, y: 0, w: 400, h: 300 });
      add(f);
      const m = {
         ...makeShape("rect", { x: 20, y: 20, w: 50, h: 50 }, DEFAULT_STYLE),
         frameId: f.id,
      };
      add(m as CanvasElement);
      board.select([m.id]);
      board.apply([{ op: "update", id: f.id, patch: { collapsed: true } }]);
      board.deleteSelection();
      expect(els().some((e) => e.id === m.id)).toBe(true);
   });

   it("the overlay has the frame tool (ADR 0044); opening it keeps it; the side chat tool works", () => {
      const f = makeFrame({ x: 0, y: 0, w: 400, h: 300 }, { collapsed: true });
      add(f);
      board.setTool("frame");
      board.openFrame(f.id);
      expect(board.ui.get().tool).toBe("frame");
      board.setTool("area");
      expect(board.ui.get().tool).toBe("area");
      board.setTool("rect");
      expect(board.ui.get().tool).toBe("rect");
   });

   it("a side chat started in the overlay is in it, and goes when it closes", () => {
      const f = makeFrame({ x: 0, y: 0, w: 400, h: 300 }, { collapsed: true });
      add(f);
      board.openFrame(f.id);
      board.startSideChat({ x: 10, y: 10 });
      expect(board.ui.get().side).toEqual({ kind: "draft", anchor: { x: 10, y: 10 }, in: f.id });
      board.closeFrame();
      expect(board.ui.get().side).toBeNull();
      board.startSideChat({ x: 10, y: 10 });
      expect(board.ui.get().side).toEqual({ kind: "draft", anchor: { x: 10, y: 10 } });
   });

   it("a side chat draft goes when its space goes by any path: another subcanvas, expand, undo", () => {
      const a = makeFrame({ x: 0, y: 0, w: 400, h: 300 }, { collapsed: true });
      const b = makeFrame({ x: 1000, y: 0, w: 400, h: 300 }, { collapsed: true });
      add(a);
      add(b);
      board.openFrame(a.id);
      board.startSideChat({ x: 10, y: 10 });
      board.openFrame(b.id);
      expect(board.ui.get().side).toBeNull();
      board.startSideChat({ x: 10, y: 10 });
      board.expandFrame(b.id);
      expect(board.ui.get().side).toBeNull();
      // A board draft goes when a subcanvas opens over it.
      board.startSideChat({ x: 10, y: 10 });
      board.openFrame(a.id);
      expect(board.ui.get().side).toBeNull();
   });

   it("a shape drawn in the overlay goes in the frame, where it was drawn", () => {
      const f = makeFrame({ x: 0, y: 0, w: 400, h: 300 }, { collapsed: true });
      add(f);
      board.openFrame(f.id);
      const r = makeShape("rect", { x: 100, y: 100, w: 50, h: 50 }, DEFAULT_STYLE);
      board.apply([{ op: "create", element: r }]);
      expect(els().find((e) => e.id === r.id)).toMatchObject({ frameId: f.id, x: 100, y: 100 });
   });
});

describe("Board: expandFrame", () => {
   const setup = () => {
      const f = makeFrame({ x: 100, y: 100, w: 400, h: 300 }, { collapsed: true });
      const m = {
         ...makeShape("rect", { x: 300, y: 250, w: 50, h: 50 }, DEFAULT_STYLE),
         frameId: f.id,
      };
      add(f);
      add(m as CanvasElement);
      return { f, m };
   };
   const get = (id: string) => els().find((e) => e.id === id);

   it("turns the subcanvas back into a frame around its members in one undo step; selects it", () => {
      const { f, m } = setup();
      board.expandFrame(f.id);
      expect(get(f.id)).toMatchObject({ x: 100, y: 100, w: 130, h: 130 });
      expect(get(f.id)).not.toHaveProperty("collapsed");
      expect(get(m.id)).toMatchObject({ x: 140, y: 140, frameId: f.id });
      expect(board.ui.get().selection).toEqual([f.id]);
      board.undo();
      expect(get(f.id)).toMatchObject({ w: 400, h: 300, collapsed: true });
      expect(get(m.id)).toMatchObject({ x: 300, y: 250 });
   });

   it("Remove frame on a subcanvas puts its members at its card, in no frame (one undo step)", () => {
      const { f, m } = setup();
      board.removeFrame(f.id);
      expect(get(f.id)).toBeUndefined();
      expect(get(m.id)).toMatchObject({ x: 140, y: 140 });
      expect(get(m.id)).not.toHaveProperty("frameId");
      board.undo();
      expect(get(f.id)).toMatchObject({ collapsed: true });
      expect(get(m.id)).toMatchObject({ x: 300, y: 250, frameId: f.id });
   });

   it("closes the subcanvas when it is open", () => {
      const { f } = setup();
      board.openFrame(f.id);
      expect(board.ui.get().openFrame).toBe(f.id);
      board.expandFrame(f.id);
      expect(board.ui.get().openFrame).toBeNull();
      expect(board.ui.get().selection).toEqual([f.id]);
   });

   it("the menu entries turn a frame into a subcanvas and back", () => {
      const { f } = setup();
      const entry = (id: string) => ELEMENT_MENU.find((e) => e.id === id)!;
      board.select([f.id]);
      expect(entry("collapse-frame").when!(board)).toBe(false);
      expect(entry("expand-frame").label).toBe("Turn back into frame");
      entry("expand-frame").run(board);
      expect(get(f.id)).not.toHaveProperty("collapsed");
      expect(entry("collapse-frame").label).toBe("Turn into subcanvas");
      entry("collapse-frame").run(board);
      expect(get(f.id)).toMatchObject({ collapsed: true });
   });
});

describe("Board: nested frames (ADR 0044)", () => {
   const get = (id: string) =>
      els().find((e) => e.id === id) as (CanvasElement & { frameId?: string }) | undefined;
   const shape = (x: number, y: number, frameId?: string) =>
      ({
         ...makeShape("rect", { x, y, w: 50, h: 50 }, DEFAULT_STYLE),
         ...(frameId ? { frameId } : {}),
      }) as CanvasElement;
   /** Subcanvas "sub" (0..1000) holds "inner" (100..500 x 100..400), which holds "m". */
   const subcanvas = () => {
      const sub = makeFrame({ x: 0, y: 0, w: 1000, h: 800 }, { collapsed: true });
      const inner = { ...makeFrame({ x: 100, y: 100, w: 400, h: 300 }), frameId: sub.id };
      add(sub);
      add(inner);
      const m = shape(150, 150, inner.id);
      add(m);
      return { sub, inner, m };
   };

   it("in a subcanvas, a new frame goes in it; a shape drawn in an inner frame goes in that one", () => {
      const { sub, inner } = subcanvas();
      board.openFrame(sub.id);
      const f = makeFrame({ x: 600, y: 100, w: 200, h: 200 });
      board.apply([{ op: "create", element: f }]);
      expect(get(f.id)?.frameId).toBe(sub.id);
      const r = shape(200, 200);
      board.apply([{ op: "create", element: r }]);
      expect(get(r.id)?.frameId).toBe(inner.id);
   });

   it("a subcanvas pasted into an open subcanvas opens as a frame around its content", () => {
      const { sub } = subcanvas();
      const t = makeFrame({ x: 2000, y: 0, w: 200, h: 150 }, { collapsed: true });
      add(t);
      add(shape(3000, 3000, t.id));
      board.select([t.id]);
      const text = board.copy()!;
      board.openFrame(sub.id);
      expect(board.paste(text)).toBe(true);
      const doc = board.doc();
      const pasted = doc.elements.find(
         (e) => e.type === "frame" && e.frameId === sub.id && e.id !== t.id && e.w !== 400,
      );
      expect(pasted).toBeDefined();
      expect(pasted?.type === "frame" && pasted.collapsed).toBeFalsy();
      const kid = doc.elements.find((e) => e.frameId === pasted!.id)!;
      expect(kid.x).toBeGreaterThanOrEqual(pasted!.x);
      expect(kid.x + kid.w).toBeLessThanOrEqual(pasted!.x + pasted!.w);
      expect(doc.elements.some((e) => e.type === "frame" && e.collapsed && e.frameId)).toBe(false);
      board.undo();
      expect(board.doc().elements).toHaveLength(doc.elements.length - 2);
   });

   it("a frame drawn (placed, then capture) takes what has the same parent, in the subcanvas", () => {
      const { sub, inner, m } = subcanvas();
      const loose = shape(620, 120, sub.id);
      add(loose);
      // A board shape at the same place is not taken.
      const onBoard = shape(640, 140);
      add(onBoard);
      board.openFrame(sub.id);
      const f = makeFrame({ x: 600, y: 100, w: 200, h: 200 });
      const create = board.place([{ op: "create", element: f }]);
      expect(create[0]).toMatchObject({ element: { frameId: sub.id } });
      // Drawn inside "inner": it goes in "inner" and takes "m".
      const g = makeFrame({ x: 120, y: 120, w: 200, h: 200 });
      expect(board.place([{ op: "create", element: g }])[0]).toMatchObject({
         element: { frameId: inner.id },
      });
      board.apply(create);
      board.capture(f.id);
      expect(get(loose.id)?.frameId).toBe(f.id);
      expect(get(onBoard.id)?.frameId).toBeUndefined();
      expect(get(m.id)?.frameId).toBe(inner.id);
   });

   it("a drag inside the subcanvas moves elements between its frames, never out of it", () => {
      const { sub, inner, m } = subcanvas();
      board.openFrame(sub.id);
      board.apply([{ op: "move", ids: [m.id], dx: 2000, dy: 0 }]);
      board.refit([m.id]);
      expect(get(m.id)?.frameId).toBe(sub.id);
      board.apply([{ op: "move", ids: [m.id], dx: -2000, dy: 0 }]);
      board.refit([m.id]);
      expect(get(m.id)?.frameId).toBe(inner.id);
   });

   it("wraps a frame with a shape; in a subcanvas the new frame stays in it", () => {
      const outer = makeFrame({ x: 0, y: 0, w: 200, h: 200 });
      add(outer);
      const r = shape(400, 0);
      add(r);
      board.select([outer.id, r.id]);
      expect(board.canWrap()).toBe(true);
      board.wrapSelection();
      const made = board.ui.get().selection[0]!;
      expect(get(outer.id)?.frameId).toBe(made);
      expect(get(r.id)?.frameId).toBe(made);
      expect(get(made)?.frameId).toBeUndefined();

      const { sub, inner } = subcanvas();
      board.openFrame(sub.id);
      board.select([inner.id]);
      board.wrapSelection();
      const w = board.ui.get().selection[0]!;
      expect(get(w)?.frameId).toBe(sub.id);
      expect(get(inner.id)?.frameId).toBe(w);
   });

   it("pins alone cannot be wrapped", () => {
      const pin = {
         id: "pin1",
         type: "pin",
         x: 0,
         y: 0,
         w: 24,
         h: 24,
         style: {},
         createdAt: 1,
         createdBy: "user",
         anchor: { x: 0, y: 24 },
      } as unknown as CanvasElement;
      add(pin);
      board.select([pin.id]);
      expect(board.canWrap()).toBe(false);
   });

   it("Turn into subcanvas is offered only when the frame can collapse", () => {
      const entry = ELEMENT_MENU.find((e) => e.id === "collapse-frame")!;
      const outer = makeFrame({ x: 0, y: 0, w: 800, h: 800 });
      const inner = { ...makeFrame({ x: 100, y: 100, w: 200, h: 200 }), frameId: outer.id };
      add(outer);
      add(inner);
      board.select([outer.id]);
      expect(entry.when!(board)).toBe(true);
      board.collapseFrame(inner.id);
      expect(get(inner.id)).toMatchObject({ collapsed: true });
      // "outer" holds a subcanvas now: no.
      expect(entry.when!(board)).toBe(false);
      board.collapseFrame(outer.id);
      expect(get(outer.id)).not.toHaveProperty("collapsed");
      // A frame inside an open subcanvas: no.
      const { sub, inner: deep } = subcanvas();
      board.openFrame(sub.id);
      board.select([deep.id]);
      expect(entry.when!(board)).toBe(false);
   });

   it("revealing an element in an inner frame of the open subcanvas keeps it open", () => {
      const { sub, m } = subcanvas();
      const cam = fakeCamera(sub.id);
      board.openFrame(sub.id);
      board.reveal([m.id]);
      expect(board.ui.get().openFrame).toBe(sub.id);
      expect(cam.revealed).toEqual([[m.id]]);
   });

   it("select all in a subcanvas takes all below it; closing drops them all", () => {
      const { sub, inner, m } = subcanvas();
      board.openFrame(sub.id);
      board.selectAll();
      expect(board.ui.get().selection).toEqual([inner.id, m.id]);
      board.closeFrame();
      expect(board.ui.get().selection).toEqual([]);
   });

   it("Remove frame on an inner frame puts its members in the outer frame; Delete takes all", () => {
      const outer = makeFrame({ x: 0, y: 0, w: 800, h: 800 });
      const inner = { ...makeFrame({ x: 100, y: 100, w: 200, h: 200 }), frameId: outer.id };
      const m = shape(150, 150, inner.id);
      add(outer);
      add(inner);
      add(m);
      board.removeFrame(inner.id);
      expect(get(m.id)?.frameId).toBe(outer.id);
      expect(board.ui.get().selection).toEqual([m.id]);
      board.undo();
      board.select([outer.id]);
      board.deleteSelection();
      expect(els()).toEqual([]);
   });

   it("Fit frame fits all below it", () => {
      const outer = makeFrame({ x: 0, y: 0, w: 800, h: 800 });
      const inner = { ...makeFrame({ x: 100, y: 100, w: 200, h: 200 }), frameId: outer.id };
      const m = shape(250, 250, inner.id);
      add(outer);
      add(inner);
      add(m);
      board.fitFrame(outer.id);
      expect(get(outer.id)).toMatchObject({ x: 68, y: 68, w: 264, h: 264 });
   });
});

describe("Board: comments", () => {
   const comments = () => els().filter((e) => e.type === "comment");

   it("startComment opens a draft (the tool goes back to select); an empty post makes nothing", () => {
      board.setTool("comment");
      board.startComment({ x: 10, y: 20 });
      expect(board.ui.get().side).toEqual({ kind: "commentDraft", anchor: { x: 10, y: 20 } });
      expect(board.ui.get().tool).toBe("select");
      expect(board.postComment("   ")).toBeNull();
      expect(comments()).toEqual([]);
      board.closeSide();
      expect(board.postComment("Which tent?")).toBeNull();
      expect(comments()).toEqual([]);
   });

   it("postComment makes the comment as one undo step and opens its thread", () => {
      const r = makeShape("rect", box, DEFAULT_STYLE);
      add(r);
      board.select([r.id]);
      board.commentOnSelection();
      const c = board.postComment("Which tent?")!;
      expect(c).toMatchObject({ type: "comment", anchor: { element: r.id }, resolved: false });
      expect(comments().map((e) => e.id)).toEqual([c.id]);
      expect(board.ui.get().side).toEqual({ kind: "comment", id: c.id });
      board.undo();
      expect(comments()).toEqual([]);
      expect(els().map((e) => e.id)).toEqual([r.id]);
   });

   it("a resolved comment is revealed only while its card is open", () => {
      board.openComment("c1", true);
      expect(board.ui.get().revealComment).toBe("c1");
      board.closeSide();
      expect(board.ui.get().revealComment).toBeNull();
   });

   it("the comments panel and the Finder are open one at a time", () => {
      board.ui.set({ finder: true });
      board.toggleComments();
      expect(board.ui.get()).toMatchObject({ comments: true, finder: false });
      board.ui.set({ finder: true });
      expect(board.ui.get()).toMatchObject({ comments: false, finder: true });
   });

   it("a comment draft started in a subcanvas goes when it closes", () => {
      const f = makeFrame({ x: 0, y: 0, w: 400, h: 300 }, { collapsed: true });
      add(f);
      board.openFrame(f.id);
      board.startComment({ x: 10, y: 10 });
      expect(board.ui.get().side).toEqual({
         kind: "commentDraft",
         anchor: { x: 10, y: 10 },
         in: f.id,
      });
      board.closeFrame();
      expect(board.ui.get().side).toBeNull();
   });

   it("the menu's Comment starts one on the selection", () => {
      const r = makeShape("rect", box, DEFAULT_STYLE);
      add(r);
      board.select([r.id]);
      ELEMENT_MENU.find((e) => e.id === "comment")!.run(board);
      expect(board.ui.get().side).toEqual({ kind: "commentDraft", anchor: { element: r.id } });
   });
});
