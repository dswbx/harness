import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_STYLE } from "../doc/look";
import { makeArrow, makeNote } from "../doc/make";
import type { CanvasElement } from "../doc/schema";
import { CanvasStore } from "../store";
import { Board } from "./board";

// Copy on the board of one Session, paste on the board of another (ADR 0040).

let stores: CanvasStore[];
let boards: Board[];

const open = async (mock: MockTransport, folder: string) => {
   const sid = await new HarnessClient(mock).createSession({
      folder,
      agentId: "codex",
      frontendId: "canvas",
   });
   const store = new CanvasStore(createSessionApi(mock, sid));
   await store.load();
   const board = new Board(store);
   stores.push(store);
   boards.push(board);
   return { store, board, els: () => store.getSnapshot().doc.elements };
};

beforeEach(() => {
   stores = [];
   boards = [];
});

afterEach(() => {
   for (const b of boards) b.dispose();
   for (const s of stores) s.dispose();
});

const png = () => new File([new Uint8Array([137, 80, 78, 71])], "map.png", { type: "image/png" });

describe("paste on another Session's board", () => {
   it("notes, html and images get files of their own in the target Session", async () => {
      const mock = new MockTransport([], []);
      const a = await open(mock, "/tmp/a");
      const b = await open(mock, "/tmp/b");
      const notePath = await a.store.notes.create("# Tents");
      const htmlPath = await a.store.notes.create("<p>Lantern</p>", undefined, "html");
      const note = makeNote(notePath, { x: 0, y: 0 });
      const html = {
         ...makeNote(htmlPath, { x: 400, y: 0 }),
         type: "html",
         path: htmlPath,
      } as CanvasElement;
      a.board.apply([
         { op: "create", element: note },
         { op: "create", element: html },
      ]);
      const [img] = await a.board.addFileList([png()], { x: 0, y: 400 });
      a.board.select([note.id, html.id, img!.id]);
      const text = a.board.copy()!;

      expect(b.board.paste(text)).toBe(true);
      await vi.waitFor(() => expect(b.els()).toHaveLength(3));
      const [n2, h2, i2] = b.els() as [
         Extract<CanvasElement, { type: "note" }>,
         Extract<CanvasElement, { type: "html" }>,
         Extract<CanvasElement, { type: "image" }>,
      ];
      await b.store.notes.load([n2.path, h2.path]);
      expect(b.store.notes.text(n2.path)).toBe("# Tents");
      expect(b.store.notes.text(h2.path)).toBe("<p>Lantern</p>");
      expect(h2.path).toMatch(/\.html$/);
      expect(i2.path).toMatch(/^canvas\/files\/map/);
      // The image is a file of the target Session now.
      await expect(b.store.image(i2.path)).resolves.toMatch(/^data:image\/png/);
      expect(b.board.ui.get().selection).toEqual(b.els().map((e) => e.id));
   });

   it("files that cannot be copied are left out; arrows to them keep a loose end", async () => {
      const mock = new MockTransport([], []);
      const a = await open(mock, "/tmp/a");
      const b = await open(mock, "/tmp/b");
      const [img] = await a.board.addFileList([png()], { x: 0, y: 0 });
      const arrow = makeArrow({ element: img!.id }, { x: 500, y: 500 }, DEFAULT_STYLE);
      a.board.apply([{ op: "create", element: arrow }]);
      a.board.select([img!.id, arrow.id]);
      const text = a.board.copy()!;
      vi.spyOn(b.store, "copyFilesFrom").mockRejectedValueOnce(new Error("unknown session"));

      expect(b.board.paste(text)).toBe(true);
      await vi.waitFor(() => expect(b.els()).toHaveLength(1));
      const [a2] = b.els();
      expect(a2).toMatchObject({ type: "arrow" });
      expect((a2 as Extract<CanvasElement, { type: "arrow" }>).from).not.toHaveProperty("element");
      expect(b.board.ui.get().notice).toMatch(/files could not be copied/);
   });

   it("in the same Session a paste still copies the note's file", async () => {
      const mock = new MockTransport([], []);
      const a = await open(mock, "/tmp/a");
      const path = await a.store.notes.create("# Tents");
      const note = makeNote(path, { x: 0, y: 0 });
      a.board.apply([{ op: "create", element: note }]);
      a.board.select([note.id]);
      const spy = vi.spyOn(a.store, "copyFilesFrom");
      expect(a.board.paste(a.board.copy()!)).toBe(true);
      await vi.waitFor(() => expect(a.els()).toHaveLength(2));
      expect(spy).not.toHaveBeenCalled();
   });
});

describe("paste cascade across Sessions", () => {
   it("a second paste after files were left out moves one step further", async () => {
      const mock = new MockTransport([], []);
      const a = await open(mock, "/tmp/a");
      const b = await open(mock, "/tmp/b");
      const [img] = await a.board.addFileList([png()], { x: 0, y: 0 });
      const arrow = makeArrow({ element: img!.id }, { x: 500, y: 500 }, DEFAULT_STYLE);
      a.board.apply([{ op: "create", element: arrow }]);
      a.board.select([img!.id, arrow.id]);
      const text = a.board.copy()!;
      vi.spyOn(b.store, "copyFilesFrom").mockRejectedValue(new Error("unknown session"));
      b.board.paste(text);
      await vi.waitFor(() => expect(b.els()).toHaveLength(1));
      b.board.paste(text);
      await vi.waitFor(() => expect(b.els()).toHaveLength(2));
      const [first, second] = b.els() as Extract<CanvasElement, { type: "arrow" }>[];
      expect(second!.to).not.toEqual(first!.to);
   });
});
