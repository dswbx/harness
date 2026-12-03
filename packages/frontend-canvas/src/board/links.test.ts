import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINK_CARD, LINK_CARD_PLAIN, LINK_CHIP } from "../doc/link";
import type { LinkElement } from "../doc/schema";
import { CanvasStore } from "../store";
import { Board } from "./board";

// Links pasted or dropped on the board, with their previews from the mock core (made-up pages: a
// URL with "fail" cannot be read, one with "plain" has no image).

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

const links = () => store.getSnapshot().doc.elements as LinkElement[];
const center = { x: 1000, y: 500 };
const settled = () => vi.waitFor(() => expect(board.ui.get().fetching).toEqual([]));

describe("paste a link", () => {
   it("a web URL alone becomes a card at the view center, selected, then gets its preview", async () => {
      expect(board.pasteFrom("https://example.test/garden-plans", [], center)).not.toBeNull();
      const [el] = links();
      expect(el).toMatchObject({
         type: "link",
         display: "card",
         url: "https://example.test/garden-plans",
      });
      expect(el!.x + el!.w / 2).toBe(center.x);
      expect(board.ui.get().selection).toEqual([el!.id]);
      expect(board.ui.get().fetching).toEqual([el!.id]);
      await settled();
      const [done] = links();
      expect(done!.preview).toMatchObject({
         title: "Garden plans",
         siteName: "example.test",
         imagePath: "canvas/files/preview.png",
      });
      expect(mock.addedFiles.has(`${sid}/canvas/files/preview.png`)).toBe(true);
      // The preview is not an undo step: one undo removes the link.
      board.undo();
      expect(links()).toEqual([]);
   });

   it("a page without an image gets a smaller card; one that cannot be read keeps the error", async () => {
      board.pasteFrom("https://example.test/plain", [], center);
      board.pasteFrom("https://example.test/fail", [], center);
      await settled();
      const [plain, failed] = links();
      expect({ w: plain!.w, h: plain!.h }).toEqual(LINK_CARD_PLAIN);
      expect(plain!.preview?.imagePath).toBeUndefined();
      expect(failed!.preview?.error).toMatch(/HTTP 404/);
      expect({ w: failed!.w, h: failed!.h }).toEqual(LINK_CARD_PLAIN);
   });

   it("text that is not one URL alone is not ours, as before", () => {
      expect(board.pasteFrom("read https://example.test later", [], center)).toBeNull();
      expect(board.pasteFrom("example.test", [], center)).toBeNull();
      expect(links()).toEqual([]);
   });

   it("files on the clipboard win over a URL next to them", async () => {
      const png = new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" });
      await board.pasteFrom("https://example.test/", [png], center);
      expect(links().map((e) => e.type)).toEqual(["image"]);
   });
});

describe("link actions", () => {
   it("dropped links land around the drop point side by side", async () => {
      board.addLinks(["https://example.test/a", "https://example.test/b"], center);
      const [a, b] = links();
      expect(a!.y).toBe(b!.y);
      expect(b!.x - a!.x).toBe(LINK_CARD.w + 24);
      await settled();
   });

   it("switches between card and chip as one undo step each; a resized card keeps its size", async () => {
      board.addLinks(["https://example.test/a"], center);
      await settled();
      const id = links()[0]!.id;
      board.setLinkDisplay(id, "link");
      expect(links()[0]).toMatchObject({ display: "link", ...LINK_CHIP });
      board.setLinkDisplay(id, "card");
      expect(links()[0]).toMatchObject({ display: "card", ...LINK_CARD });
      board.undo();
      expect(links()[0]!.display).toBe("link");
      board.redo();
      // A refresh of a card the user made larger keeps that size.
      board.apply([{ op: "update", id, patch: { w: 500, h: 400 } }]);
      await board.fetchPreview(id, true);
      expect(links()[0]).toMatchObject({ w: 500, h: 400 });
   });

   it("selectedLink is the link selected alone", () => {
      board.addLinks(["https://example.test/a", "https://example.test/b"], center);
      expect(board.selectedLink()).toBeNull();
      board.select([links()[0]!.id]);
      expect(board.selectedLink()?.url).toBe("https://example.test/a");
   });
});
