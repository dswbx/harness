import { createSessionApi, HarnessClient, type Task, type TaskDep } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Op } from "./doc/ops";
import { emptyDoc, parse, serialize } from "./doc/parse";
import { type CanvasDoc, type CanvasElement, NO_TERMINAL } from "./doc/schema";
import { CANVAS_FILE, CanvasNotReady, CanvasStore } from "./store";

const rect = (id: string, label = id): CanvasElement => ({
   id,
   type: "rect",
   x: 0,
   y: 0,
   w: 10,
   h: 10,
   style: {},
   createdAt: 1,
   createdBy: "user",
   label,
});
const create = (id: string): Op[] => [{ op: "create", element: rect(id) }];
const docOf = (...ids: string[]): CanvasDoc => ({
   version: 1,
   elements: ids.map((id) => rect(id)),
});
const idsOf = (doc: CanvasDoc) => doc.elements.map((e) => e.id);

let mock: MockTransport;
let sid: string;
let store: CanvasStore;

/** The file as the mock holds it, parsed. */
function file(path = CANVAS_FILE): CanvasDoc | string | undefined {
   const text = mock.frontendFiles.get(sid)?.get(path);
   if (text === undefined) return undefined;
   const r = parse(text);
   return r.ok ? r.doc : text;
}
/** Writes the file without an event, as if the watcher missed it. */
const writeSilently = (text: string) => {
   const m = mock.frontendFiles.get(sid) ?? new Map<string, string>();
   m.set(CANVAS_FILE, text);
   mock.frontendFiles.set(sid, m);
};
const writes = () =>
   vi.mocked(mock.execute).mock.calls.filter(([c]) => c.type === "FrontendWrite").length;

async function open(content?: string) {
   if (content !== undefined) writeSilently(content);
   store = new CanvasStore(createSessionApi(mock, sid));
   await store.load();
   return store;
}

beforeEach(async () => {
   mock = new MockTransport([], []);
   sid = await new HarnessClient(mock).createSession({
      folder: "/tmp/garden",
      agentId: "codex",
      frontendId: "canvas",
   });
   vi.spyOn(mock, "execute");
   vi.useFakeTimers();
});

afterEach(() => {
   store.dispose();
   vi.useRealTimers();
});

describe("CanvasStore", () => {
   it("a missing file is an empty document, not written until it changes", async () => {
      await open();
      expect(store.getSnapshot()).toMatchObject({ status: "ready", doc: emptyDoc(), error: null });
      await vi.advanceTimersByTimeAsync(1000);
      expect(writes()).toBe(0);
      expect(file()).toBeUndefined();
   });

   it("writes once, 300 ms after the last change", async () => {
      await open(serialize(emptyDoc()));
      store.apply(create("a"));
      await vi.advanceTimersByTimeAsync(200);
      store.apply(create("b"));
      await vi.advanceTimersByTimeAsync(200);
      store.apply(create("c"));
      await vi.advanceTimersByTimeAsync(299);
      expect(writes()).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(writes()).toBe(1);
      expect(file()).toEqual(docOf("a", "b", "c"));
      expect(mock.frontendFiles.get(sid)?.get(CANVAS_FILE)).toBe(serialize(docOf("a", "b", "c")));
   });

   it("without a file, writes the first change at once (a new Quick Session is then kept)", async () => {
      await open();
      store.apply(create("a"));
      await vi.advanceTimersByTimeAsync(0);
      expect(writes()).toBe(1);
      expect(file()).toEqual(docOf("a"));
      // From then on, changes wait for the quiet time again.
      store.apply(create("b"));
      await vi.advanceTimersByTimeAsync(299);
      expect(writes()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(file()).toEqual(docOf("a", "b"));
   });

   it("without a file and a write that fails, quick changes wait for the quiet time", async () => {
      const api = createSessionApi(mock, sid);
      let tries = 0;
      store = new CanvasStore({
         ...api,
         frontendWrite: async () => {
            tries++;
            throw new Error("disk full");
         },
      });
      await store.load();
      store.apply(create("a"));
      await vi.advanceTimersByTimeAsync(0);
      expect(tries).toBe(1);
      expect(store.getSnapshot().saveFailed).toBe(true);
      // A drag: many changes, 50 ms apart.
      for (const id of ["b", "c", "d", "e", "f"]) {
         store.apply(create(id));
         await vi.advanceTimersByTimeAsync(50);
      }
      expect(tries).toBe(1);
      await vi.advanceTimersByTimeAsync(250);
      expect(tries).toBe(2);
      expect(idsOf(store.getSnapshot().doc)).toEqual(["a", "b", "c", "d", "e", "f"]);
   });

   it("ignores the change event of its own write", async () => {
      await open();
      const seen = vi.fn();
      store.subscribe(seen);
      store.apply(create("a"));
      seen.mockClear();
      await vi.advanceTimersByTimeAsync(300);
      await store.flush();
      expect(writes()).toBe(1);
      expect(seen).not.toHaveBeenCalled();
   });

   it("on conflict reloads, applies its changes again and writes again", async () => {
      await open(serialize(docOf("a")));
      store.apply(create("mine"));
      writeSilently(serialize(docOf("a", "theirs")));
      await vi.advanceTimersByTimeAsync(300);
      expect(writes()).toBe(2);
      expect(idsOf(store.getSnapshot().doc)).toEqual(["a", "theirs", "mine"]);
      expect(file()).toEqual(store.getSnapshot().doc);
   });

   it("reloads on a change from outside", async () => {
      await open(serialize(docOf("a")));
      mock.writeFrontendFile(sid, CANVAS_FILE, serialize(docOf("a", "b")));
      await store.flush();
      expect(store.getSnapshot().doc).toEqual(docOf("a", "b"));
      // Another file in frontend/ is not the board.
      mock.writeFrontendFile(sid, "other.json", serialize(docOf("x")));
      await store.flush();
      expect(store.getSnapshot().doc).toEqual(docOf("a", "b"));
      expect(writes()).toBe(0);
   });

   it("keeps unwritten changes over a change from outside", async () => {
      await open(serialize(docOf("a")));
      store.apply([{ op: "update", id: "a", patch: { label: "mine" } }]);
      mock.writeFrontendFile(sid, CANVAS_FILE, serialize(docOf("a", "b")));
      await vi.advanceTimersByTimeAsync(300);
      const expected: CanvasDoc = { version: 1, elements: [rect("a", "mine"), rect("b")] };
      expect(store.getSnapshot().doc).toEqual(expected);
      expect(file()).toEqual(expected);
   });

   it("undo and redo are written too", async () => {
      await open();
      store.apply(create("a"));
      store.apply([{ op: "move", ids: ["a"], dx: 50, dy: 0 }], { undoKey: "drag" });
      store.apply([{ op: "move", ids: ["a"], dx: 50, dy: 0 }], { undoKey: "drag" });
      expect(store.undo()).toBe(true);
      await vi.advanceTimersByTimeAsync(300);
      expect(file()).toEqual(docOf("a"));
      expect(store.getSnapshot()).toMatchObject({ canUndo: true, canRedo: true });
      store.redo();
      await store.flush();
      expect((file() as CanvasDoc).elements[0]?.x).toBe(100);
   });

   it("on load, a terminal element whose tab is not open (an earlier run) gets no tab", async () => {
      const term = (id: string, terminalId: number): CanvasElement => ({
         ...rect(id),
         type: "terminal",
         terminalId,
      });
      // This run has tab 1 (made on the first list) and tab 2; tab 5 was of an earlier run.
      await createSessionApi(mock, sid).terminalOpen();
      await open(serialize({ version: 1, elements: [term("live", 2), term("old", 5)] }));
      const ids = () =>
         store.getSnapshot().doc.elements.map((e) => e.type === "terminal" && e.terminalId);
      expect(ids()).toEqual([2, NO_TERMINAL]);
      expect(store.getSnapshot().canUndo).toBe(false);
      await vi.advanceTimersByTimeAsync(400);
      expect(
         (file() as CanvasDoc).elements.map((e) => e.type === "terminal" && e.terminalId),
      ).toEqual([2, NO_TERMINAL]);
   });

   it("measured sizes are written but not undoable", async () => {
      await open();
      store.apply(create("a"));
      store.apply([{ op: "update", id: "a", patch: { measured: { w: 12, h: 30 } } }], {
         undoable: false,
      });
      store.undo();
      expect(store.getSnapshot()).toMatchObject({ doc: emptyDoc(), canUndo: false });
   });

   it.each([
      ["not JSON", '{"version": 1, "elements": ['],
      ["a newer version", JSON.stringify({ version: 2, elements: [], board: {} })],
   ])("never overwrites a file that is %s until the user recovers", async (_, broken) => {
      await open(broken);
      expect(store.getSnapshot().status).toBe("broken");
      expect(store.getSnapshot().error).toBeTruthy();
      expect(() => store.apply(create("a"))).toThrow(CanvasNotReady);
      await vi.advanceTimersByTimeAsync(1000);
      expect(writes()).toBe(0);
      expect(file()).toBe(broken);

      vi.setSystemTime(1764000000000);
      await store.recover();
      expect(file("canvas.broken-1764000000000.json")).toBe(broken);
      expect(file()).toEqual(emptyDoc());
      expect(store.getSnapshot()).toMatchObject({ status: "ready", error: null });
   });

   it("a broken file fixed from outside loads again", async () => {
      await open("{");
      mock.writeFrontendFile(sid, CANVAS_FILE, serialize(docOf("a")));
      await store.flush();
      expect(store.getSnapshot()).toMatchObject({ status: "ready", doc: docOf("a"), error: null });
   });
   it("after conflicts on every try, says the save failed and writes with the next change", async () => {
      const api = createSessionApi(mock, sid);
      let interfere = true;
      let n = 0;
      store = new CanvasStore({
         ...api,
         // Another writer changes the file before each of our writes.
         frontendWrite: async (path, content, base) => {
            if (interfere) writeSilently(serialize(docOf(`other-${n++}`)));
            return api.frontendWrite(path, content, base);
         },
      });
      await store.load();
      store.apply(create("a"));
      await vi.advanceTimersByTimeAsync(300);
      await store.flush();
      expect(store.getSnapshot()).toMatchObject({ status: "ready", saveFailed: true });
      expect(store.getSnapshot().error).toMatch(/changed elsewhere/);
      expect(idsOf(store.getSnapshot().doc)).toContain("a");

      interfere = false;
      store.apply(create("b"));
      await vi.advanceTimersByTimeAsync(300);
      await store.flush();
      expect(store.getSnapshot()).toMatchObject({ saveFailed: false, error: null });
      expect(idsOf(file() as CanvasDoc)).toEqual(expect.arrayContaining(["a", "b"]));
   });

   it("sleeps without users (stops listening, keeps undo) and reads again when used again", async () => {
      const api = createSessionApi(mock, sid);
      let listening = 0;
      const counted =
         <A extends unknown[]>(sub: (...a: A) => Promise<() => void>) =>
         async (...a: A) => {
            const off = await sub(...a);
            listening++;
            return () => {
               listening--;
               off();
            };
         };
      store = new CanvasStore({
         ...api,
         frontendFileChanged: counted(api.frontendFileChanged),
         panelSourceChanged: counted(api.panelSourceChanged),
      });
      const release = store.retain();
      await store.load();
      store.apply(create("a"));
      await store.flush();
      await vi.waitFor(() => expect(listening).toBe(1));

      release();
      await vi.advanceTimersByTimeAsync(999);
      expect(listening).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(listening).toBe(0));
      expect(store.idle).toBe(true);

      // Changed while asleep (no watch, e.g. after an archive): the next user reads it again.
      writeSilently(serialize(docOf("a", "b")));
      const reads = vi.mocked(mock.execute).mock.calls.filter(([c]) => c.type === "FrontendRead");
      const before = reads.length;
      const again = store.retain();
      await store.load();
      expect(
         vi.mocked(mock.execute).mock.calls.filter(([c]) => c.type === "FrontendRead").length,
      ).toBe(before + 1);
      expect(idsOf(store.getSnapshot().doc)).toEqual(["a", "b"]);
      expect(store.getSnapshot().canUndo).toBe(true);
      await vi.waitFor(() => expect(listening).toBe(1));
      again();
   });
});

describe("CanvasStore task effects (dependency changes, ADR 0041)", () => {
   const d1: TaskDep[] = [{ id: "t1", kind: "blocks" }];
   /** Make t3 wait on t1 (blocks). */
   const addT1 = { taskId: "t3", dep: "t1", kind: "blocks" as const };

   /**
    * A store over a task store that holds each task's deps (`deps`), records each deps write, and
    * refuses while `refuse` is set. While `hold` is set, writes wait until it is called. The next
    * `failReads` reads fail.
    */
   async function withTasks() {
      const calls: [string, TaskDep[] | null | undefined][] = [];
      const deps = new Map<string, TaskDep[]>();
      const state: { refuse: boolean; hold: Promise<void> | null; failReads: number } = {
         refuse: false,
         hold: null,
         failReads: 0,
      };
      store = new CanvasStore({
         ...createSessionApi(mock, sid),
         readTask: async (id) => {
            if (state.failReads > 0) {
               state.failReads--;
               throw new Error("read failed");
            }
            return { id, deps: deps.get(id) ?? [] } as Task;
         },
         updateTask: async (id, patch) => {
            await state.hold;
            if (state.refuse) throw new Error("the task is gone");
            calls.push([id, patch.deps]);
            deps.set(id, patch.deps ?? []);
            return {} as Task;
         },
      });
      await store.load();
      const notices: string[] = [];
      store.onNotice((t) => notices.push(t));
      return { calls, deps, state, notices };
   }

   it("a deps change is an undo step: undo takes it out, redo puts it back", async () => {
      const { calls } = await withTasks();
      expect(await store.changeDeps([addT1])).toBe(true);
      expect(calls).toEqual([["t3", d1]]);
      expect(store.getSnapshot().canUndo).toBe(true);
      expect(store.undo()).toBe(true);
      await vi.waitFor(() => expect(calls.at(-1)).toEqual(["t3", []]));
      expect(store.redo()).toBe(true);
      await vi.waitFor(() => expect(calls.at(-1)).toEqual(["t3", d1]));
      // No doc ops: nothing to write.
      await vi.advanceTimersByTimeAsync(1000);
      expect(writes()).toBe(0);
   });

   it("undo and redo keep a dep changed elsewhere since (task panel, Agent)", async () => {
      const { calls, deps } = await withTasks();
      await store.changeDeps([addT1]);
      // The task panel adds t2 and makes t1 follow_up.
      deps.set("t3", [
         { id: "t1", kind: "follow_up" },
         { id: "t2", kind: "blocks" },
      ]);
      store.undo();
      await vi.waitFor(() => expect(calls.at(-1)).toEqual(["t3", [{ id: "t2", kind: "blocks" }]]));
      store.redo();
      await vi.waitFor(() =>
         expect(calls.at(-1)).toEqual([
            "t3",
            [
               { id: "t2", kind: "blocks" },
               { id: "t1", kind: "blocks" },
            ],
         ]),
      );
   });

   it("undo of an add whose dep is gone already is no change, not an error", async () => {
      const { calls, deps, notices } = await withTasks();
      await store.changeDeps([addT1]);
      deps.set("t3", []);
      store.undo();
      await vi.advanceTimersByTimeAsync(10);
      expect(calls).toHaveLength(1);
      expect(notices).toEqual([]);
      expect(store.getSnapshot().canRedo).toBe(true);
   });

   it("two quick changes on one task keep both", async () => {
      const { calls } = await withTasks();
      const a = store.changeDeps([addT1]);
      const b = store.changeDeps([{ taskId: "t3", dep: "t2", kind: "follow_up" }]);
      expect(await Promise.all([a, b])).toEqual([true, true]);
      expect(calls.at(-1)).toEqual([
         "t3",
         [
            { id: "t1", kind: "blocks" },
            { id: "t2", kind: "follow_up" },
         ],
      ]);
   });

   it("an undo while the deps write runs undoes that change, not the step before it", async () => {
      const { calls, state } = await withTasks();
      store.apply(create("a"));
      let release = () => {};
      state.hold = new Promise((r) => {
         release = r;
      });
      const done = store.changeDeps([addT1]);
      expect(store.undo()).toBe(true);
      // The doc step before it stays.
      expect(idsOf(store.getSnapshot().doc)).toEqual(["a"]);
      release();
      expect(await done).toBe(true);
      await vi.waitFor(() =>
         expect(calls).toEqual([
            ["t3", d1],
            ["t3", []],
         ]),
      );
      expect(store.getSnapshot()).toMatchObject({ canUndo: true, canRedo: true });
   });

   it("cards placed and deps changed in one gesture are one undo step", async () => {
      const { calls } = await withTasks();
      store.apply(create("card"), { undoKey: "g" });
      await store.changeDeps([addT1], "g");
      store.undo();
      expect(idsOf(store.getSnapshot().doc)).toEqual([]);
      await vi.waitFor(() => expect(calls.at(-1)).toEqual(["t3", []]));
      expect(store.getSnapshot().canUndo).toBe(false);
   });

   it("a refused change leaves no undo step and shows a notice", async () => {
      const { state, notices } = await withTasks();
      state.refuse = true;
      expect(await store.changeDeps([addT1])).toBe(false);
      expect(store.getSnapshot().canUndo).toBe(false);
      expect(notices).toEqual(["The dependency could not be changed: the task is gone"]);
   });

   it("a change that is no change leaves no undo step", async () => {
      const { deps, calls } = await withTasks();
      deps.set("t3", d1);
      expect(await store.changeDeps([addT1])).toBe(false);
      expect(calls).toEqual([]);
      expect(store.getSnapshot().canUndo).toBe(false);
   });

   it("an undo queued before a write whose read fails leaves the dep as it was", async () => {
      const { calls, deps, state, notices } = await withTasks();
      // t3 waits on t1 (blocks); the line is switched to follow-up, then undone at once.
      deps.set("t3", d1);
      state.failReads = 1;
      const done = store.changeDeps([{ taskId: "t3", dep: "t1", kind: "follow_up" }]);
      expect(store.undo()).toBe(true);
      expect(await done).toBe(false);
      await vi.advanceTimersByTimeAsync(10);
      expect(calls).toEqual([]);
      expect(deps.get("t3")).toEqual(d1);
      expect(notices).toEqual(["The dependency could not be changed: read failed"]);
   });

   it("an undo the task store refuses drops the step and shows a notice", async () => {
      const { state, notices } = await withTasks();
      await store.changeDeps([addT1]);
      state.refuse = true;
      expect(store.undo()).toBe(true);
      await vi.waitFor(() => expect(notices).toHaveLength(1));
      expect(store.getSnapshot()).toMatchObject({ canUndo: false, canRedo: false });
   });
});
