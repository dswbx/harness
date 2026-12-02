import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_STYLE } from "../elements/look";
import { makeShape } from "../elements/make";
import { CanvasStore } from "../store";
import { Board } from "./board";

// Drop and paste of files (plan section 9), through the mock core.

let mock: MockTransport;
let sid: string;
let store: CanvasStore;
let board: Board;

beforeEach(async () => {
   mock = new MockTransport([], []);
   sid = await new HarnessClient(mock).createSession({
      folder: "/tmp/trips",
      agentId: "codex",
      frontendId: "canvas",
   });
   store = new CanvasStore(createSessionApi(mock, sid));
   await store.load();
   board = new Board(store);
});

afterEach(() => {
   board.dispose();
   store.dispose();
});

const els = () => store.getSnapshot().doc.elements;
/** The copied files of this Session (the mock's fixture Sessions have some too). */
const files = () => [...mock.canvasFiles.keys()].filter((k) => k.startsWith(`${sid}/`));
const png = () => new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" });
const center = { x: 1000, y: 500 };

describe("paste", () => {
   it("an image on the clipboard becomes an image element at the view center, one undo step", async () => {
      const done = board.pasteFrom("", [png()], center);
      expect(done).not.toBeNull();
      await done;
      expect(els()).toMatchObject([{ type: "image", path: "canvas/files/image.png", crop: null }]);
      const [img] = els();
      expect(img!.x + img!.w / 2).toBe(center.x);
      expect(img!.y + img!.h / 2).toBe(center.y);
      expect(board.ui.get().selection).toEqual([img!.id]);
      board.undo();
      expect(els()).toEqual([]);
      expect(files()).toHaveLength(1);
   });

   it("board elements on the clipboard still paste as elements, even with a file next to them", async () => {
      const r = makeShape("rect", { x: 0, y: 0, w: 100, h: 80 }, DEFAULT_STYLE);
      board.apply([{ op: "create", element: r }]);
      board.select([r.id]);
      const text = board.copy()!;
      await board.pasteFrom(text, [png()], center);
      expect(els().map((e) => e.type)).toEqual(["rect", "rect"]);
      expect(files()).toHaveLength(0);
   });

   it("is not ours without elements or files", () => {
      expect(board.pasteFrom("just words", [], center)).toBeNull();
      expect(board.pasteFrom(undefined, [], center)).toBeNull();
   });
});

describe("drop", () => {
   it("several files land around the drop point, side by side", async () => {
      const files = [
         png(),
         new File(["a,b"], "plan.csv", { type: "text/csv" }),
         new File(["x"], "image.png", { type: "image/png" }),
      ];
      await board.addFileList(files, { x: 0, y: 0 });
      expect(els().map((e) => [e.type, "path" in e && e.path])).toEqual([
         ["image", "canvas/files/image.png"],
         ["file", "canvas/files/plan.csv"],
         ["image", "canvas/files/image-2.png"],
      ]);
      const xs = els().map((e) => e.x);
      expect(new Set(xs).size).toBe(3);
      // One undo step takes back the whole drop.
      board.undo();
      expect(els()).toEqual([]);
   });

   it("a path drop (Tauri) is copied by the core; a refused file shows why and adds nothing", async () => {
      await board.addFiles([{ type: "path", path: "/Users/me/Desktop/trip.pdf" }], { x: 0, y: 0 });
      expect(els()).toMatchObject([{ type: "file", name: "trip.pdf", mime: "application/pdf" }]);

      vi.spyOn(store, "addFiles").mockRejectedValueOnce(new Error("big.mov is too large"));
      await board.addFiles([{ type: "path", path: "/big.mov" }], { x: 0, y: 0 });
      expect(els()).toHaveLength(1);
      expect(board.ui.get().notice).toBe("The files could not be added: big.mov is too large");
   });

   it("deleting the element keeps the copied file", async () => {
      await board.addFileList([png()], { x: 0, y: 0 });
      board.select([els()[0]!.id]);
      board.deleteSelection();
      expect(els()).toEqual([]);
      expect(files()).toHaveLength(1);
   });
});

describe("open and show", () => {
   it("opens a file element's copy; Show in Finder needs the app", async () => {
      await board.addFiles([{ type: "path", path: "/tmp/notes.md" }], { x: 0, y: 0 });
      const id = els()[0]!.id;
      board.select([id]);
      expect(board.selectedFile()?.id).toBe(id);
      board.openFile(id);
      await vi.waitFor(() => expect(mock.openedCanvasFiles).toHaveLength(1));
      expect(mock.openedCanvasFiles[0]).toMatch(/\/canvas\/files\/notes\.md$/);
      board.revealFile(id);
      expect(board.ui.get().notice).toBe("Show in Finder works in the app only.");
   });
});
