import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import type { Shoot } from "@harness/frontend-kit/artifacts";
import { lineTone } from "@harness/frontend-kit/tasks";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { receiptsOf } from "../chat/receipts";
import { fileElements } from "../doc/files";
import { parse, serialize } from "../doc/parse";
import type { CanvasDoc, CanvasElement } from "../doc/schema";
import { CANVAS_FILE, CanvasStore } from "../store";
import { answerCanvas } from "./answer";
import { VIEW_MARGIN, viewArea, viewZoom } from "./area";
import { CanvasRequest } from "./Request";

const rect = (id: string, x: number, y = 0): CanvasElement => ({
   id,
   type: "rect",
   x,
   y,
   w: 100,
   h: 50,
   style: {},
   createdAt: 1,
   createdBy: "user",
   label: id,
});
const start: CanvasDoc = { version: 1, elements: [rect("a", 0), rect("far", 5000, 5000)] };
const THREAD = "thread-main";

let mock: MockTransport;
let sid: string;
let store: CanvasStore;

const noShoot: Shoot = () => Promise.reject(new Error("no capture"));
/** Renders what `shoot` got (content, or a function of the error reporter). */
const draw = (content: Parameters<Shoot>[0], report = (_: string) => {}) =>
   render((typeof content === "function" ? content(report) : content) as ReactNode).container;
const TURN = "turn-1";
const ask = (tool: string, input: unknown, shoot = noShoot, turn = TURN) =>
   answerCanvas(store, { tool, input, thread_id: THREAD, turn_id: turn }, shoot);
const fileDoc = () => {
   const r = parse(mock.frontendFiles.get(sid)?.get(CANVAS_FILE) ?? "");
   return r.ok ? r.doc : null;
};

beforeEach(async () => {
   mock = new MockTransport([], []);
   sid = await new HarnessClient(mock).createSession({
      folder: "/tmp/garden",
      agentId: "codex",
      frontendId: "canvas",
   });
   mock.frontendFiles.set(sid, new Map([[CANVAS_FILE, serialize(start)]]));
   store = new CanvasStore(createSessionApi(mock, sid));
});

afterEach(() => {
   cleanup();
   store.dispose();
});

describe("canvas tools through the store", () => {
   it("canvas_edit applies as the Thread, writes the file, and a Turn's calls are one undo step", async () => {
      const first = JSON.parse(
         (
            await ask("canvas_edit", {
               ops: [{ op: "create", type: "rect", ref: "b", x: 200, y: 0 }],
            })
         ).text!,
      );
      expect(first.summary).toBe("+1 element");
      const b = first.refs.b as string;
      await ask("canvas_edit", { ops: [{ op: "move", ids: ["a", b], dx: 10, dy: 0 }] });
      expect(fileDoc()?.elements.map((e) => [e.id, e.x])).toEqual([
         ["a", 10],
         ["far", 5000],
         [b, 210],
      ]);
      const groups = store.agentGroupsAfter(0);
      expect(groups.map((g) => [g.origin, g.turn])).toEqual([
         [THREAD, TURN],
         [THREAD, TURN],
      ]);
      expect(new Set(groups.map((g) => g.undoKey)).size).toBe(1);
      expect(store.getSnapshot().doc.elements.find((e) => e.id === b)?.createdBy).toBe(THREAD);

      // While the Turn runs: no receipt yet. Ended: one, and its Undo takes back both calls.
      const anchors = new Map([[TURN, "row-1"]]);
      expect(receiptsOf(store).list(THREAD, anchors, TURN)).toEqual([]);
      const [receipt] = receiptsOf(store).list(THREAD, anchors, null);
      expect(receipt).toMatchObject({ anchor: "row-1", label: "Canvas: +1 element, moved 1" });
      expect(receiptsOf(store).undo(receipt!)).toBe(true);
      expect(store.getSnapshot().doc).toEqual(start);
   });

   it("canvas_edit checks icon names against Lucide (loaded on demand)", async () => {
      const ok = JSON.parse(
         (
            await ask("canvas_edit", {
               ops: [{ op: "create", type: "icon", ref: "i", x: 0, y: 0, name: "database" }],
            })
         ).text!,
      );
      expect(store.getSnapshot().doc.elements.find((e) => e.id === ok.refs.i)).toMatchObject({
         type: "icon",
         name: "database",
         w: 48,
      });
      await expect(
         ask("canvas_edit", { ops: [{ op: "create", type: "icon", x: 0, y: 0, name: "databse" }] }),
      ).rejects.toThrow(/unknown icon "databse"/);
      // A brace needs no icon list.
      await ask("canvas_edit", { ops: [{ op: "create", type: "brace", x: 0, y: 0 }] });
   });

   it("two Turns are two undo steps and two receipts, with no View on screen", async () => {
      await ask("canvas_edit", { ops: [{ op: "move", ids: ["a"], dx: 10, dy: 0 }] });
      await ask(
         "canvas_edit",
         { ops: [{ op: "move", ids: ["far"], dx: 1, dy: 0 }] },
         noShoot,
         "turn-2",
      );
      const anchors = new Map([
         [TURN, "row-1"],
         ["turn-2", "row-2"],
      ]);
      const list = receiptsOf(store).list(THREAD, anchors, null);
      expect(list.map((r) => [r.turn, r.anchor, r.label])).toEqual([
         [TURN, "row-1", "Canvas: moved 1"],
         ["turn-2", "row-2", "Canvas: moved 1"],
      ]);
      // Undo takes back the newest Turn only.
      store.undo();
      expect(store.getSnapshot().doc.elements.map((e) => e.x)).toEqual([10, 5000]);
   });

   it("a canvas_edit with an invalid op changes nothing", async () => {
      await store.load();
      const before = store.getSnapshot().doc;
      await expect(
         ask("canvas_edit", {
            ops: [
               { op: "move", ids: ["a"], dx: 1, dy: 1 },
               { op: "delete", ids: ["zz"] },
            ],
         }),
      ).rejects.toThrow("op 1 (delete): no element zz. Nothing was changed.");
      await expect(ask("canvas_edit", { ops: [] })).rejects.toThrow(/ops must be a list/);
      expect(store.getSnapshot().doc).toBe(before);
      expect(store.agentGroupsAfter(0)).toEqual([]);
   });

   it("a canvas_edit whose request expires while it copies changes nothing", async () => {
      await store.load();
      const before = store.getSnapshot().doc;
      const file = mock.frontendFiles.get(sid)?.get(CANVAS_FILE);
      const now = Date.now();
      const copy = { path: "canvas/files/pic.png", name: "pic.png", size: 3, mime: "image/png" };
      // The copy ends after the core stopped waiting (its 60 s).
      const later = vi.spyOn(Date, "now").mockReturnValue(now);
      // Restored also when an assertion below fails.
      onTestFinished(() => later.mockRestore());
      vi.spyOn(store, "addSources").mockImplementation(async () => {
         later.mockReturnValue(now + 61_000);
         return [{ ...copy, natural_w: 10, natural_h: 10 }];
      });
      const image = { op: "create", type: "image", source: "pic.png", x: 0, y: 200 };
      const edit = (expires_at_ms: number) =>
         answerCanvas(
            store,
            {
               tool: "canvas_edit",
               input: { ops: [image] },
               thread_id: THREAD,
               turn_id: TURN,
               expires_at_ms,
            },
            noShoot,
         );
      await expect(edit(now + 60_000)).rejects.toThrow(/expired.*Nothing was changed/);
      expect(store.getSnapshot().doc).toBe(before);
      expect(mock.frontendFiles.get(sid)?.get(CANVAS_FILE)).toBe(file);
      expect(store.agentGroupsAfter(0)).toEqual([]);
      // With time left, it applies.
      await edit(now + 200_000);
      expect(store.getSnapshot().doc.elements.some((e) => e.type === "image")).toBe(true);
   });

   it("canvas_edit copies no file for invalid input, and plans on the board after the copy", async () => {
      await store.load();
      const copy = {
         path: "canvas/files/pic.png",
         name: "pic.png",
         size: 3,
         mime: "image/png",
         natural_w: 10,
         natural_h: 10,
      };
      const addSources = vi.spyOn(store, "addSources").mockImplementation(async () => {
         // The user edits the board while the Agent's file is copied.
         store.apply([{ op: "move", ids: ["a"], dx: 40, dy: 0 }]);
         return [copy];
      });
      const image = { op: "create", type: "image", source: "pic.png", x: 0, y: 200 };
      await expect(
         ask("canvas_edit", { ops: [image, { op: "move", ids: ["a"], dx: "far", dy: 0 }] }),
      ).rejects.toThrow();
      expect(addSources).not.toHaveBeenCalled();
      await ask("canvas_edit", {
         ops: [image, { op: "update", id: "far", set: { label: "later" } }],
      });
      expect(addSources).toHaveBeenCalledTimes(1);
      const doc = store.getSnapshot().doc;
      expect(doc.elements.find((e) => e.id === "a")?.x).toBe(40);
      expect(doc.elements.find((e) => e.id === "far")).toMatchObject({ label: "later" });
      expect(doc.elements.some((e) => e.type === "image")).toBe(true);
   });

   it("canvas_get answers JSON and checks its input", async () => {
      const r = JSON.parse((await ask("canvas_get", { query: "far" })).text!);
      expect(r.elements.map((e: CanvasElement) => e.id)).toEqual(["far"]);
      await expect(ask("canvas_get", { idz: [] })).rejects.toThrow(/invalid input for canvas_get/);
   });

   it("canvas_get gives dropped images and files their absolute path; canvas_view draws them", async () => {
      await store.load();
      const [img, file] = await store.addFiles([
         { type: "data", name: "map.png", mime: "image/png", data: btoa("png") },
         { type: "data", name: "route.pdf", mime: "application/pdf", data: btoa("pdf") },
      ]);
      store.apply(
         fileElements([img!, file!], { x: 600, y: 0 }).map((element) => ({
            op: "create",
            element,
         })),
      );
      const r = JSON.parse((await ask("canvas_get", { query: "route" })).text!);
      expect(r.elements).toMatchObject([
         {
            type: "file",
            path: "canvas/files/route.pdf",
            absPath: `/Users/mock/.harness-dev/sessions/${sid}/frontend/canvas/files/route.pdf`,
         },
      ]);
      const all = JSON.parse((await ask("canvas_get", {})).text!).elements;
      expect(all.find((e: CanvasElement) => e.type === "image").absPath).toMatch(
         /frontend\/canvas\/files\/map\.png$/,
      );
      expect(all.find((e: CanvasElement) => e.type === "rect").absPath).toBeUndefined();

      let drawn: HTMLElement | null = null;
      const shoot: Shoot = async (content) => {
         drawn = draw(content);
         return { png: new Blob(["png!"], { type: "image/png" }), width: 1, height: 1, errors: [] };
      };
      await ask("canvas_view", { area: { x: 0, y: -200, w: 1200, h: 400 } }, shoot);
      expect(drawn!.querySelector("img")?.getAttribute("src")).toBe(
         `data:image/png;base64,${btoa("png")}`,
      );
      expect(drawn!.textContent).toContain("route.pdf");
   });

   it("task cards: canvas_get gives their Task and deps, canvas_view draws cards and dependency lines", async () => {
      for (const id of ["t1", "t2"]) mock.tasks.get(id)!.deps = [];
      mock.tasks.get("t3")!.deps = [
         { id: "t1", kind: "blocks" },
         { id: "t2", kind: "follow_up" },
      ];
      const made = JSON.parse(
         (
            await ask("canvas_edit", {
               ops: ["t1", "t2", "t3"].map((taskId, i) => ({
                  op: "create",
                  type: "task",
                  ref: taskId,
                  x: i === 2 ? 600 : 0,
                  y: i === 1 ? 300 : 0,
                  taskId,
               })),
            })
         ).text!,
      );
      const r = JSON.parse((await ask("canvas_get", {})).text!);
      const t3 = r.elements.find((e: { taskId?: string }) => e.taskId === "t3");
      expect(t3).toMatchObject({ title: mock.tasks.get("t3")!.title, waitsOn: ["t1"] });
      expect(r.deps).toEqual([
         { from: made.refs.t1, to: made.refs.t3, kind: "blocks" },
         { from: made.refs.t2, to: made.refs.t3, kind: "follow_up" },
      ]);

      let drawn: HTMLElement | null = null;
      const shoot: Shoot = async (content) => {
         drawn = draw(content);
         return { png: new Blob(["png!"], { type: "image/png" }), width: 1, height: 1, errors: [] };
      };
      await ask("canvas_view", { ids: [made.refs.t1, made.refs.t2, made.refs.t3] }, shoot);
      expect(drawn!.textContent).toContain(mock.tasks.get("t3")!.title);
      expect(drawn!.textContent).toContain("waits on 1");
      const lines = [...drawn!.querySelectorAll("[data-dep]")];
      expect(lines.map((l) => l.getAttribute("data-dep"))).toEqual(["blocks", "follow_up"]);
      // The Graph view's colors: the status of the task waited on.
      expect(lines.map((l) => l.getAttribute("data-tone"))).toEqual([
         lineTone("blocks", mock.tasks.get("t1")),
         lineTone("follow_up", mock.tasks.get("t2")),
      ]);
      expect(lines[1]!.querySelector("path")?.getAttribute("stroke-dasharray")).toBe("6 5");
   });

   it("canvas_view draws a card of a Task outside this Session external, as canvas_get says", async () => {
      Object.assign(mock.tasks.get("t1")!, { origin_session_id: sid, sessions: [] });
      Object.assign(mock.tasks.get("t2")!, {
         origin_session_id: "s-other",
         origin_title: "Packing list",
         sessions: [],
      });
      const made = JSON.parse(
         (
            await ask("canvas_edit", {
               ops: ["t1", "t2"].map((taskId, i) => ({
                  op: "create",
                  type: "task",
                  ref: taskId,
                  x: i * 400,
                  y: 0,
                  taskId,
               })),
            })
         ).text!,
      );
      const r = JSON.parse((await ask("canvas_get", {})).text!);
      const external = (taskId: string) =>
         r.elements.find((e: { taskId?: string }) => e.taskId === taskId).external;
      expect([external("t1"), external("t2")]).toEqual([undefined, true]);

      let drawn: HTMLElement | null = null;
      const shoot: Shoot = async (content) => {
         drawn = draw(content);
         return { png: new Blob(["png!"], { type: "image/png" }), width: 1, height: 1, errors: [] };
      };
      await ask("canvas_view", { ids: [made.refs.t1, made.refs.t2] }, shoot);
      const card = (ref: string) => drawn!.querySelector(`[data-element="${made.refs[ref]}"]`)!;
      expect(card("t1").querySelector("[data-outside]")).toBeNull();
      expect(card("t2").querySelector("[data-outside]")).not.toBeNull();
      expect(card("t2").textContent).toContain("Other session");
      expect(card("t2").textContent).toContain("Packing list");
   });

   it("canvas_edit makes a note's file first; canvas_get gives its path; canvas_view draws its text", async () => {
      const r = JSON.parse(
         (
            await ask("canvas_edit", {
               ops: [{ op: "create", type: "note", ref: "n", x: 0, y: 200, markdown: "# Ferry" }],
            })
         ).text!,
      );
      const id = r.refs.n as string;
      const { path, absPath } = r.files[id];
      expect(mock.panelFiles.get(sid)?.get(path)).toBe("# Ferry");
      expect(absPath).toBe(`/Users/mock/.harness-dev/sessions/${sid}/panels/${path}`);
      expect(fileDoc()?.elements.find((e) => e.id === id)).toMatchObject({ type: "note", path });

      // The Agent edits the file: canvas_get finds it by the new text.
      mock.writePanelFile(sid, path, "# Ferry\n\nLeaves at 9");
      await waitFor(() => expect(store.notes.text(path)).toContain("Leaves at 9"));
      const got = JSON.parse((await ask("canvas_get", { query: "leaves at" })).text!);
      expect(got.elements).toMatchObject([{ id, path, absPath }]);

      let drawn: HTMLElement | null = null;
      const shoot: Shoot = async (content) => {
         drawn = draw(content);
         return { png: new Blob(["png!"], { type: "image/png" }), width: 1, height: 1, errors: [] };
      };
      await ask("canvas_view", { ids: [id] }, shoot);
      expect(drawn!.textContent).toContain("Leaves at 9");
   });

   it("canvas_edit makes an html file; canvas_get gives its content and errors; canvas_view runs it in a frame", async () => {
      const r = JSON.parse(
         (
            await ask("canvas_edit", {
               ops: [{ op: "create", type: "html", ref: "h", x: 0, y: 200, html: "<b>Puffin</b>" }],
            })
         ).text!,
      );
      const id = r.refs.h as string;
      const { path } = r.files[id];
      expect(path).toMatch(/\.html$/);
      expect(mock.panelFiles.get(sid)?.get(path)).toBe("<b>Puffin</b>");

      // Without `content`: no text. With it: the file's text. Errors always.
      const plain = JSON.parse((await ask("canvas_get", { ids: [id] })).text!);
      expect(plain.elements[0].content).toBeUndefined();
      store.reportFrameError(id, "ReferenceError: tern is not defined");
      const got = JSON.parse((await ask("canvas_get", { ids: [id], content: true })).text!);
      expect(got.elements[0]).toMatchObject({
         content: "<b>Puffin</b>",
         errors: ["ReferenceError: tern is not defined"],
      });

      // set.html writes the file.
      await ask("canvas_edit", { ops: [{ op: "update", id, set: { html: "<i>Gannet</i>" } }] });
      expect(mock.panelFiles.get(sid)?.get(path)).toBe("<i>Gannet</i>");

      let drawn: HTMLElement | null = null;
      const shoot: Shoot = async (content) => {
         drawn = draw(content);
         return {
            png: new Blob(["png!"], { type: "image/png" }),
            width: 1,
            height: 1,
            errors: ["SyntaxError: bad"],
         };
      };
      const v = await ask("canvas_view", { ids: [id] }, shoot);
      expect(drawn!.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-scripts");
      expect(v.text).toContain("Script errors in html elements: SyntaxError: bad");
   });

   it("refuses while the board file is broken", async () => {
      mock.frontendFiles.get(sid)!.set(CANVAS_FILE, "{nope");
      await expect(ask("canvas_get", {})).rejects.toThrow(/cannot be used \(broken\)/);
   });

   it("canvas_view draws the asked area off screen and answers a PNG", async () => {
      let drawn: HTMLElement | null = null;
      const shoot = vi.fn<Shoot>(async (content, opts) => {
         drawn = draw(content);
         expect(opts?.width).toBe(100 + 2 * VIEW_MARGIN + 32);
         return { png: new Blob(["png!"], { type: "image/png" }), width: 1, height: 1, errors: [] };
      });
      const r = await ask("canvas_view", { ids: ["a"] }, shoot);
      expect(r.image).toEqual({ mime: "image/png", data: btoa("png!") });
      expect(r.text).toBe("The board at x -40, y -40, w 180, h 130 (canvas px).");
      expect(drawn!.querySelector('[data-element="a"]')).toBeTruthy();
      expect(drawn!.querySelector('[data-element="far"]')).toBeNull();
      expect(drawn!.textContent).toContain("a");
   });

   it("canvas_edit makes a frame and its members in one undo step; canvas_view draws open and collapsed frames", async () => {
      const r = JSON.parse(
         (
            await ask("canvas_edit", {
               ops: [
                  { op: "create", type: "frame", ref: "open", x: -20, y: -20, w: 300, h: 100 },
                  { op: "create", type: "frame", ref: "shut", x: 4900, y: 4900, name: "Later" },
               ],
            })
         ).text!,
      );
      const { open, shut } = r.refs as Record<string, string>;
      // "a" lies wholly inside the first; "far" inside the second.
      const el = (id: string) => store.getSnapshot().doc.elements.find((e) => e.id === id)!;
      expect(el("a").frameId).toBe(open);
      expect(el("far").frameId).toBe(shut);
      // The arrow is drawn before the frame collapses (then "far" is out of reach without `in`).
      await ask("canvas_edit", {
         ops: [
            { op: "create", type: "arrow", from: { element: "a" }, to: { element: "far" } },
            { op: "update", id: shut, set: { collapsed: true } },
            { op: "update", id: "a", set: { w: 400 } },
         ],
      });

      let drawn: HTMLElement | null = null;
      const shoot: Shoot = async (content) => {
         drawn = draw(content);
         return { png: new Blob(["png!"], { type: "image/png" }), width: 1, height: 1, errors: [] };
      };
      await ask("canvas_view", {}, shoot);
      const nodes = [...drawn!.querySelectorAll("[data-element]")].map((n) =>
         n.getAttribute("data-element"),
      );
      // Frames first (behind), the collapsed frame's member hidden.
      expect(nodes).toEqual([open, shut, "a"]);
      const card = drawn!.querySelector(`[data-element="${shut}"]`) as HTMLElement;
      expect(card.textContent).toBe("Later1");
      expect(card.style.width).toBe("240px");
      expect(drawn!.querySelector(`[data-element="${open}"]`)!.textContent).toBe("Frame");
      // "a" now reaches past its frame's right edge: it is cut there.
      expect((drawn!.querySelector('[data-element="a"]') as HTMLElement).style.clipPath).toBe(
         "inset(0px 120px 0px 0px)",
      );
      // The arrow ends at the card, not at the hidden element.
      const path = drawn!.querySelector("path")!.getAttribute("d")!;
      const end = path.match(/(-?[\d.]+)[ ,](-?[\d.]+)\s*$/)!;
      expect(Number(end[1])).toBeLessThan(5000);

      const [receipt] = receiptsOf(store).list(THREAD, new Map([[TURN, "row-1"]]), null);
      expect(receiptsOf(store).undo(receipt!)).toBe(true);
      expect(store.getSnapshot().doc).toEqual(start);
   });

   it("canvas_view and canvas_edit with in: a subcanvas's members in its local coordinates", async () => {
      const made = JSON.parse(
         (
            await ask("canvas_edit", {
               ops: [
                  { op: "create", type: "frame", ref: "f", x: 4900, y: 4900, name: "Later" },
                  { op: "update", id: "f", set: { collapsed: true } },
               ],
            })
         ).text!,
      );
      const f = made.refs.f as string;
      // "far" (5000, 5000) is now at 100, 100 inside f. A new rect at local 300, 0.
      const added = JSON.parse(
         (
            await ask("canvas_edit", {
               in: f,
               ops: [{ op: "create", type: "rect", ref: "r", x: 300, y: 0 }],
            })
         ).text!,
      );
      const r = added.refs.r as string;
      expect(store.getSnapshot().doc.elements.find((e) => e.id === r)).toMatchObject({
         x: 5200,
         y: 4900,
         frameId: f,
      });
      const got = JSON.parse((await ask("canvas_get", { in: f })).text!);
      expect(got.subcanvas).toEqual({ id: f, name: "Later" });
      expect(got.elements.map((e: { id: string; x: number }) => [e.id, e.x])).toEqual([
         ["far", 100],
         [r, 300],
      ]);

      let drawn: HTMLElement | null = null;
      const shoot: Shoot = async (content) => {
         drawn = draw(content);
         return { png: new Blob(["png!"], { type: "image/png" }), width: 1, height: 1, errors: [] };
      };
      const shown = () =>
         [...drawn!.querySelectorAll("[data-element]")].map((n) => n.getAttribute("data-element"));
      // Inside: only its members, in local px.
      const inside = await ask("canvas_view", { in: f }, shoot);
      expect(shown()).toEqual(["far", r]);
      expect(inside.text).toBe(
         `Subcanvas ${f} ("Later") at x 60, y -40, w 440, h 230 (its local canvas px: 0, 0 is the frame's top-left corner).`,
      );
      // On the board: its card, not its members.
      await ask("canvas_view", {}, shoot);
      expect(shown()).toEqual([f, "a"]);
      await expect(ask("canvas_view", { ids: ["far"] }, shoot)).rejects.toThrow(
         `far is in subcanvas ${f} (a collapsed frame), not on the board: use "in": "${f}".`,
      );
      await expect(ask("canvas_view", { in: f, ids: ["a"] }, shoot)).rejects.toThrow(
         `No element a in subcanvas ${f}.`,
      );
      await expect(ask("canvas_view", { in: "a" }, shoot)).rejects.toThrow(
         "Element a is a rect, not a subcanvas",
      );
      await expect(
         ask("canvas_edit", { ops: [{ op: "move", ids: ["far"], dx: 1, dy: 0 }] }),
      ).rejects.toThrow(`far is in subcanvas ${f}`);
   });

   it("the view area: by ids with a margin, as given, or the whole board; large areas draw smaller", () => {
      expect(viewArea(start, { ids: ["a"] })).toEqual({ x: -40, y: -40, w: 180, h: 130 });
      expect(viewArea(start, { area: { x: 1, y: 2, w: 3, h: 4 } })).toEqual({
         x: 1,
         y: 2,
         w: 3,
         h: 4,
      });
      expect(viewArea(start, {})).toEqual({ x: -40, y: -40, w: 5180, h: 5130 });
      expect(() => viewArea(start, { ids: ["zz"] })).toThrow("No element zz on the board.");
      expect(() => viewArea({ version: 1, elements: [] }, {})).toThrow("The board is empty.");
      expect(viewZoom({ x: 0, y: 0, w: 800, h: 400 })).toBe(1);
      expect(viewZoom({ x: 0, y: 0, w: 3136, h: 400 })).toBe(0.5);
   });
});

describe("CanvasRequest", () => {
   it("answers the request through the Session's store and reports done", async () => {
      vi.spyOn(mock, "execute");
      const onDone = vi.fn();
      const request = {
         type: "FrontendRequest" as const,
         session_id: sid,
         request_id: "r1",
         thread_id: THREAD,
         turn_id: null,
         frontend_id: "canvas",
         tool: "canvas_get",
         input: { ids: ["a"] },
         last_seq: 0,
      };
      render(<CanvasRequest api={createSessionApi(mock, sid)} request={request} onDone={onDone} />);
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      const answer = vi
         .mocked(mock.execute)
         .mock.calls.map(([c]) => c)
         .find((c) => c.type === "AnswerFrontendRequest");
      expect(answer).toMatchObject({ request_id: "r1", answer: { error: null } });
      const text = (answer as { answer: { text: string } }).answer.text;
      expect(JSON.parse(text).elements[0].id).toBe("a");
   });
});
