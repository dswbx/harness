import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileElements } from "../doc/files";
import { LINK_CARD, LINK_CARD_ISSUE, makeLink } from "../doc/link";
import { parse, serialize } from "../doc/parse";
import type { CanvasDoc, CanvasElement, LinkElement } from "../doc/schema";
import { CANVAS_FILE, CanvasStore } from "../store";
import { answerCanvas } from "./answer";
import { planEdit } from "./edit";

// The Agent creates links, images and files (plan section 7): same element and same copy step as the
// user's paste and drop, with files limited to the Workspace and the Session Directory.

const THREAD = "thread-main";
const FOLDER = "/tmp/garden";
const start: CanvasDoc = { version: 1, elements: [] };

let mock: MockTransport;
let sid: string;
let store: CanvasStore;

const edit = (ops: unknown[]) =>
   answerCanvas(
      store,
      { tool: "canvas_edit", input: { ops }, thread_id: THREAD, turn_id: "t1" },
      () => Promise.reject(new Error("no capture")),
   );
const els = () => store.getSnapshot().doc.elements;
/** An element without what differs per creation: who, when, where, which id. */
const shape = (e: CanvasElement) => {
   const { id: _i, x: _x, y: _y, createdAt: _c, createdBy: _b, ...rest } = e;
   return rest;
};
const file = () => {
   const r = parse(mock.frontendFiles.get(sid)?.get(CANVAS_FILE) ?? "");
   return r.ok ? r.doc : null;
};

beforeEach(async () => {
   mock = new MockTransport([], []);
   sid = await new HarnessClient(mock).createSession({
      folder: FOLDER,
      agentId: "codex",
      frontendId: "canvas",
   });
   mock.frontendFiles.set(sid, new Map([[CANVAS_FILE, serialize(start)]]));
   store = new CanvasStore(createSessionApi(mock, sid));
});

afterEach(() => store.dispose());

describe("canvas_edit create link", () => {
   it("makes the element a paste makes, then reads the page without the board on screen", async () => {
      const url = "https://example.test/posts/hello-world";
      await edit([{ op: "create", type: "link", x: 40, y: 60, url }]);
      const [el] = els();
      expect(el).toMatchObject({
         type: "link",
         url,
         display: "card",
         createdBy: THREAD,
         x: 40,
         y: 60,
      });
      expect(shape(el!)).toEqual(shape(makeLink(url, { x: 0, y: 0 })));
      // No View: the store reads the page itself (Link Previews).
      await expect
         .poll(() => (els()[0] as { preview?: { title?: string } }).preview?.title)
         .toBe("Posts hello world");
      await store.flush();
      expect(file()?.elements[0]).toMatchObject({ preview: { title: "Posts hello world" } });
   });

   it("gives a Linear issue the issue card size while Linear is connected", async () => {
      const url = "https://linear.app/acme/issue/ACM-7/fix-the-widget";
      store.setIssueLookup({ connected: true, peek: () => ({ status: "loading" }) as never });
      await edit([{ op: "create", type: "link", x: 0, y: 0, url }]);
      expect(els()[0]).toMatchObject({ w: LINK_CARD_ISSUE.w, h: LINK_CARD_ISSUE.h });
      store.setIssueLookup({ connected: false, peek: () => ({ status: "loading" }) as never });
      await edit([{ op: "create", type: "link", x: 0, y: 400, url }]);
      expect(els()[1]).toMatchObject({ w: LINK_CARD.w, h: LINK_CARD.h });
   });

   it("takes display and a size, keeps the card size by default", async () => {
      await edit([
         { op: "create", type: "link", x: 0, y: 0, url: "https://example.test/a", display: "link" },
         {
            op: "create",
            type: "link",
            x: 0,
            y: 200,
            url: "https://example.test/b",
            w: 400,
            h: 150,
         },
      ]);
      expect(els().map((e) => [e.w, e.h, (e as { display: string }).display])).toEqual([
         [300, 40, "link"],
         [400, 150, "card"],
      ]);
      expect(LINK_CARD.w).toBe(320);
   });

   it("a chip's label and icon on create and update; an empty label shows the URL again", async () => {
      await edit([
         {
            op: "create",
            type: "link",
            ref: "a",
            x: 0,
            y: 0,
            url: "https://example.test/a",
            display: "link",
            label: " Seed list ",
            icon: "sprout",
         },
         { op: "create", type: "link", x: 0, y: 80, url: "https://example.test/b", icon: "none" },
      ]);
      const [a, b] = els() as LinkElement[];
      expect(a).toMatchObject({ label: "Seed list", icon: "sprout" });
      expect(b).toMatchObject({ icon: "none" });
      expect(b!.label).toBeUndefined();
      await edit([{ op: "update", id: a!.id, set: { label: "", icon: "favicon" } }]);
      expect((els()[0] as LinkElement).label).toBeUndefined();
      expect((els()[0] as LinkElement).icon).toBe("favicon");
      await expect(
         edit([{ op: "update", id: a!.id, set: { icon: "no-such-icon-here" } }]),
      ).rejects.toThrow(/unknown icon/);
      await expect(
         edit([{ op: "create", type: "text", x: 0, y: 0, text: "x", icon: "sprout" }]),
      ).rejects.toThrow(/icon cannot be set on a text/);
   });

   it("refuses anything but an http or https URL, and changes nothing", async () => {
      for (const url of [
         "ftp://example.test/x",
         "javascript:alert(1)",
         "example.test",
         "file:///etc/hosts",
      ])
         await expect(edit([{ op: "create", type: "link", x: 0, y: 0, url }])).rejects.toThrow(
            /http or https/,
         );
      await expect(edit([{ op: "create", type: "link", x: 0, y: 0 }])).rejects.toThrow(
         /needs a url/,
      );
      await expect(
         edit([{ op: "create", type: "rect", x: 0, y: 0, url: "https://example.test/" }]),
      ).rejects.toThrow(/url is for links/);
      expect(els()).toEqual([]);
   });
});

describe("canvas_edit create image and file", () => {
   it("copies a Workspace file into the Session and makes the element a drop makes", async () => {
      await edit([{ op: "create", type: "file", x: 10, y: 20, source: "docs/Plan v2.pdf" }]);
      const [el] = els();
      expect(el).toMatchObject({
         type: "file",
         path: "canvas/files/Plan_v2.pdf",
         name: "Plan v2.pdf",
         mime: "application/pdf",
         size: 1024,
         createdBy: THREAD,
         x: 10,
         y: 20,
         w: 240,
         h: 64,
      });
      // The same input dropped by the user.
      const added = await store.addFiles([{ type: "path", path: "docs/Plan v2.pdf" }]);
      const dropped = fileElements(added, { x: 0, y: 0 })[0]!;
      expect(shape(el!)).toEqual({ ...shape(dropped), path: "canvas/files/Plan_v2.pdf" });
      expect(mock.addedFiles.has(`${sid}/canvas/files/Plan_v2.pdf`)).toBe(true);
   });

   it("an image is the same as a dropped one (the mock cannot read its size: the fallback box)", async () => {
      await edit([{ op: "create", type: "image", x: 0, y: 0, source: `${FOLDER}/pics/shot.png` }]);
      const [el] = els();
      expect(el).toMatchObject({ type: "image", path: "canvas/files/shot.png", crop: null });
      const added = await store.addFiles([{ type: "path", path: `${FOLDER}/pics/shot.png` }]);
      expect(shape(el!)).toEqual({
         ...shape(fileElements(added, { x: 0, y: 0 })[0]!),
         path: "canvas/files/shot.png",
      });
   });

   it("refuses a path outside the Workspace, naming the allowed folders, and changes nothing", async () => {
      for (const source of ["/etc/hosts", "../secret.png", "pics/../../secret.png"]) {
         const e = await edit([{ op: "create", type: "file", x: 0, y: 0, source }]).catch((x) => x);
         expect(String(e.message), source).toMatch(/Workspace.*Session Directory/);
         expect(String(e.message), source).toMatch(/Nothing was changed/);
      }
      expect(els()).toEqual([]);
      expect([...mock.addedFiles.keys()].filter((k) => k.startsWith(`${sid}/`))).toEqual([]);
   });

   it("an image op with a file of another type fails; a file op with an image fails", async () => {
      await expect(
         edit([{ op: "create", type: "image", x: 0, y: 0, source: "docs/plan.pdf" }]),
      ).rejects.toThrow(/not an image.*create a file/);
      await expect(
         edit([{ op: "create", type: "file", x: 0, y: 0, source: "pics/shot.png" }]),
      ).rejects.toThrow(/is an image.*create an image/);
      expect(els()).toEqual([]);
   });

   it("copies nothing when another op of the call is invalid", async () => {
      await expect(
         edit([
            { op: "create", type: "file", x: 0, y: 0, source: "docs/a.pdf" },
            { op: "create", type: "rect" },
         ]),
      ).rejects.toThrow(/op 1/);
      expect([...mock.addedFiles.keys()].filter((k) => k.startsWith(`${sid}/`))).toEqual([]);
   });
});

describe("canvas_edit create frame", () => {
   it("makes a frame; links and files made in it join it, by place or by frameId", async () => {
      await edit([
         { op: "create", type: "frame", ref: "f", x: 0, y: 0, w: 800, h: 600, name: "Research" },
         { op: "create", type: "link", x: 40, y: 40, url: "https://example.test/a" },
         { op: "create", type: "file", x: 2000, y: 0, source: "docs/notes.pdf", frameId: "f" },
         { op: "create", type: "link", x: 3000, y: 0, url: "https://example.test/b" },
      ]);
      const [frame, inside, named, outside] = els();
      expect(frame).toMatchObject({ type: "frame", name: "Research", createdBy: THREAD });
      expect(inside).toMatchObject({ type: "link", frameId: frame!.id });
      expect(named).toMatchObject({ type: "file", frameId: frame!.id });
      expect(outside).not.toHaveProperty("frameId");
      await store.flush();
      expect(file()?.elements.map((e) => e.frameId)).toEqual([
         undefined,
         frame!.id,
         frame!.id,
         undefined,
      ]);
   });
});

describe("planEdit images", () => {
   const png = {
      path: "canvas/files/p.png",
      name: "p.png",
      size: 9,
      mime: "image/png",
      natural_w: 1000,
      natural_h: 500,
   };
   const made = (extra: object) => {
      const p = planEdit(
         start,
         { ops: [{ op: "create", type: "image", x: 5, y: 6, source: "p.png", ...extra }] },
         THREAD,
         1,
         undefined,
         new Map([[0, png]]),
      );
      const op = p.ops[0];
      return op?.op === "create" ? op.element : null;
   };

   it("fills the natural size and a drop's default box; one side given keeps the ratio", () => {
      expect(made({})).toMatchObject({ naturalW: 1000, naturalH: 500, w: 480, h: 240, x: 5, y: 6 });
      expect(made({ w: 200 })).toMatchObject({ w: 200, h: 100 });
      expect(made({ h: 100 })).toMatchObject({ w: 200, h: 100 });
      expect(made({ w: 100, h: 100 })).toMatchObject({ w: 100, h: 100 });
   });

   it("needs a source and checks the type of the fields", () => {
      expect(() =>
         planEdit(start, { ops: [{ op: "create", type: "image", x: 0, y: 0 }] }, THREAD),
      ).toThrow(/needs a source/);
      expect(() =>
         planEdit(
            start,
            { ops: [{ op: "create", type: "note", x: 0, y: 0, source: "a.png" }] },
            THREAD,
         ),
      ).toThrow(/source is for images and files/);
   });
});

describe("canvas_edit create task", () => {
   it("makes a card for an existing Task, default size", async () => {
      const r = JSON.parse(
         (await edit([{ op: "create", type: "task", ref: "c", x: 10, y: 20, taskId: "t1" }])).text!,
      );
      const [el] = els();
      expect(el).toMatchObject({ type: "task", taskId: "t1", x: 10, y: 20, w: 240, h: 64 });
      expect(el?.createdBy).toBe(THREAD);
      expect(r.refs).toEqual({ c: el?.id });
      expect(r.existing).toBeUndefined();
      expect(file()?.elements).toHaveLength(1);
   });

   it("refuses an unknown Task or a missing taskId, and changes nothing", async () => {
      await expect(
         edit([{ op: "create", type: "task", x: 0, y: 0, taskId: "t999" }]),
      ).rejects.toThrow(/no Task t999: make it first with task_add/);
      await expect(edit([{ op: "create", type: "task", x: 0, y: 0 }])).rejects.toThrow(
         /needs a taskId/,
      );
      await expect(
         edit([{ op: "create", type: "rect", x: 0, y: 0, taskId: "t1" }]),
      ).rejects.toThrow(/taskId is for task cards/);
      await expect(
         edit([{ op: "create", type: "task", x: 0, y: 0, taskId: "t1", label: "x" }]),
      ).rejects.toThrow(/label cannot be set on a task/);
      expect(els()).toEqual([]);
   });

   it("a Task with a card gets no second one: the answer gives the card it has", async () => {
      await edit([{ op: "create", type: "task", x: 0, y: 0, taskId: "t2" }]);
      const [card] = els();
      const r = JSON.parse(
         (
            await edit([
               { op: "create", type: "task", ref: "again", x: 400, y: 0, taskId: "t2" },
               { op: "create", type: "arrow", from: { element: "again" }, to: { x: 600, y: 0 } },
            ])
         ).text!,
      );
      expect(els().filter((e) => e.type === "task")).toHaveLength(1);
      expect(r.existing).toEqual({ t2: card?.id });
      expect(r.note).toMatch(/no second card/);
      expect(r.refs).toEqual({ again: card?.id });
      // The arrow bound to the card it has.
      const arrow = els().find((e) => e.type === "arrow");
      expect(arrow?.type === "arrow" && arrow.from).toEqual({ element: card?.id });
      // Twice in one call: one card.
      await edit([
         { op: "create", type: "task", x: 0, y: 300, taskId: "t3" },
         { op: "create", type: "task", x: 0, y: 600, taskId: "t3" },
      ]);
      expect(els().filter((e) => e.type === "task" && e.taskId === "t3")).toHaveLength(1);
   });

   it("a task card moves and resizes with update, nothing else", async () => {
      await edit([{ op: "create", type: "task", ref: "c", x: 0, y: 0, taskId: "t1" }]);
      const [card] = els();
      await edit([{ op: "update", id: card!.id, set: { x: 50, w: 300 } }]);
      expect(els()[0]).toMatchObject({ x: 50, w: 300 });
      await expect(edit([{ op: "update", id: card!.id, set: { label: "x" } }])).rejects.toThrow(
         /label cannot be set on a task/,
      );
   });
});
