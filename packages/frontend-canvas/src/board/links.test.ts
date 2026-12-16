import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINK_CARD, LINK_CARD_ISSUE, LINK_CARD_PLAIN, LINK_CARD_PR, LINK_CHIP } from "../doc/link";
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

   it("repeated pastes at the same point cascade while the last one still sits there", async () => {
      const png = new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" });
      const els = () => store.getSnapshot().doc.elements;
      const corner = (i: number) => ({ x: els()[i]!.x, y: els()[i]!.y });
      board.pasteFrom("https://example.test/a", [], center);
      board.pasteFrom("https://example.test/a", [], center);
      await board.pasteFrom("", [png], center);
      const first = corner(0);
      expect(corner(1)).toEqual({ x: first.x + 24, y: first.y + 24 });
      const img = els()[2]!;
      expect({ x: img.x + img.w / 2, y: img.y + img.h / 2 }).toEqual({
         x: center.x + 48,
         y: center.y + 48,
      });
      // Moved away: the next paste lands at the point again.
      board.apply([{ op: "update", id: img.id, patch: { x: 0, y: 0 } }]);
      board.pasteFrom("https://example.test/b", [], center);
      expect(corner(3)).toEqual(first);
      // Another point starts over there.
      board.pasteFrom("https://example.test/c", [], { x: 0, y: 0 });
      board.pasteFrom("https://example.test/c", [], center);
      expect(corner(5)).toEqual(first);
      // Board elements: a step from the copied ones, one more per repeat; again one step once the last was moved.
      board.select([els()[0]!.id]);
      const text = board.copy()!;
      board.pasteFrom(text, [], center);
      board.pasteFrom(text, [], center);
      expect(corner(6)).toEqual({ x: first.x + 24, y: first.y + 24 });
      expect(corner(7)).toEqual({ x: first.x + 48, y: first.y + 48 });
      board.apply([{ op: "update", id: els()[7]!.id, patch: { x: 0, y: 0 } }]);
      board.pasteFrom(text, [], center);
      expect(corner(8)).toEqual({ x: first.x + 24, y: first.y + 24 });
      await settled();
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

   it("Edit link: a new URL as one undo step, label and icon kept, the new page read", async () => {
      board.addLinks(["https://example.test/garden-plans"], center);
      await settled();
      const id = links()[0]!.id;
      board.setLinkDisplay(id, "link");
      board.setLinkLabel(id, "My garden");
      board.setLinkIcon(id, "sprout");
      expect(board.setLinkUrl(id, "https://example.test/tool-shed")).toBe(true);
      expect(links()[0]).toMatchObject({
         url: "https://example.test/tool-shed",
         label: "My garden",
         icon: "sprout",
      });
      expect(links()[0]!.preview).toBeUndefined();
      expect(board.ui.get().fetching).toEqual([id]);
      await settled();
      expect(links()[0]!.preview?.title).toBe("Tool shed");
      // One undo: the old URL and its preview again.
      board.undo();
      expect(links()[0]).toMatchObject({
         url: "https://example.test/garden-plans",
         label: "My garden",
         preview: { title: "Garden plans" },
      });
   });

   it("undo of Edit link brings back the card's old size with its old preview", async () => {
      board.addLinks(["https://example.test/garden-plans"], center);
      await settled();
      const id = links()[0]!.id;
      expect(links()[0]).toMatchObject(LINK_CARD);
      board.setLinkUrl(id, "https://example.test/plain");
      await settled();
      expect(links()[0]).toMatchObject(LINK_CARD_PLAIN);
      board.undo();
      expect(links()[0]).toMatchObject({ ...LINK_CARD, preview: { title: "Garden plans" } });
   });

   it("Edit link refuses what is not a web URL; 'update text' drops the label", async () => {
      board.addLinks(["https://example.test/garden-plans"], center);
      await settled();
      const id = links()[0]!.id;
      board.setLinkLabel(id, "My garden");
      const before = links()[0];
      for (const bad of ["example.test/x", "ftp://example.test/x", "", "javascript:alert(1)"])
         expect(board.setLinkUrl(id, bad)).toBe(false);
      expect(links()[0]).toBe(before);
      expect(board.setLinkUrl(id, "https://example.test/tool-shed", true)).toBe(true);
      expect(links()[0]!.label).toBeUndefined();
      await settled();
   });

   it("a chip's text: saved when edit mode ends, dropped on Escape; empty text shows the URL again", async () => {
      board.addLinks(["https://example.test/garden-plans"], center);
      await settled();
      const id = links()[0]!.id;
      // A card is not edited in place.
      board.startEditing(id);
      expect(board.ui.get().editing).toBeNull();
      board.setLinkDisplay(id, "link");
      let draft = "Seeds";
      const edit = () => {
         board.startEditing(id);
         return board.onLeaveEdit(id, (save) => save && board.setLinkLabel(id, draft));
      };
      edit();
      board.stopEditing(false);
      expect(links()[0]!.label).toBeUndefined();
      edit();
      board.stopEditing();
      expect(links()[0]!.label).toBe("Seeds");
      draft = "  ";
      edit();
      board.stopEditing();
      expect(links()[0]!.label).toBeUndefined();
      board.undo();
      expect(links()[0]!.label).toBe("Seeds");
   });

   it("selectedLink is the link selected alone", () => {
      board.addLinks(["https://example.test/a", "https://example.test/b"], center);
      expect(board.selectedLink()).toBeNull();
      board.select([links()[0]!.id]);
      expect(board.selectedLink()?.url).toBe("https://example.test/a");
   });
});

describe("Linear issue links", () => {
   const ISSUE = "https://linear.app/acme/issue/ACM-7/fix-the-widget";
   const connect = (connected: boolean) =>
      store.setIssueLookup({
         connected,
         peek: () => ({ status: "loading" }) as never,
      });

   it("a pasted issue URL gets the issue card size while Linear is connected, centered", () => {
      connect(true);
      board.pasteFrom(ISSUE, [], center);
      const [el] = links();
      expect({ w: el!.w, h: el!.h }).toEqual(LINK_CARD_ISSUE);
      expect(Math.abs(el!.x + el!.w / 2 - center.x)).toBeLessThanOrEqual(0.5); // positions are whole pixels
      expect(Math.abs(el!.y + el!.h / 2 - center.y)).toBeLessThanOrEqual(0.5);
   });

   it("keeps the page card size when Linear is not connected", () => {
      connect(false);
      board.pasteFrom(ISSUE, [], center);
      expect({ w: links()[0]!.w, h: links()[0]!.h }).toEqual(LINK_CARD);
   });

   it("Show as card uses the issue card size", () => {
      connect(true);
      board.pasteFrom(ISSUE, [], center);
      const id = links()[0]!.id;
      board.setLinkDisplay(id, "link");
      expect(links()[0]).toMatchObject(LINK_CHIP);
      board.setLinkDisplay(id, "card");
      expect(links()[0]).toMatchObject(LINK_CARD_ISSUE);
   });

   it("an old card at the page card size shrinks once; a resized one stays", () => {
      connect(false);
      board.pasteFrom(ISSUE, [], center);
      board.pasteFrom(ISSUE, [], { x: 5000, y: 5000 });
      const [a, b] = links();
      store.apply([{ op: "update", id: b!.id, patch: { w: 400, h: 280 } }]);
      connect(true);
      store.fitLiveCard(a!.id);
      store.fitLiveCard(b!.id);
      expect(links()[0]).toMatchObject(LINK_CARD_ISSUE);
      expect(links()[1]).toMatchObject({ w: 400, h: 280 });
      // Not an undo step.
      board.undo();
      expect(links()[0]).toMatchObject(LINK_CARD_ISSUE);
   });

   it("a card at the plain page size (a Linear page read without a login) shrinks once too", () => {
      connect(true);
      board.pasteFrom(ISSUE, [], center);
      const [a] = links();
      store.apply([{ op: "update", id: a!.id, patch: { ...LINK_CARD_PLAIN } }]);
      store.fitLiveCard(a!.id);
      expect(links()[0]).toMatchObject(LINK_CARD_ISSUE);
   });

   it("a chip at the plain page size stays a chip", () => {
      connect(true);
      board.pasteFrom(ISSUE, [], center);
      const [a] = links();
      store.apply([{ op: "update", id: a!.id, patch: { display: "link", ...LINK_CARD_PLAIN } }]);
      store.fitLiveCard(a!.id);
      expect(links()[0]).toMatchObject(LINK_CARD_PLAIN);
   });

   it("a card at an earlier issue card size shrinks once too", () => {
      connect(true);
      board.pasteFrom(ISSUE, [], center);
      const [a] = links();
      store.apply([{ op: "update", id: a!.id, patch: { w: 360, h: 200 } }]);
      store.fitLiveCard(a!.id);
      expect(links()[0]).toMatchObject(LINK_CARD_ISSUE);
   });

   it("+N not on board: issue cards left (parent, blockers) and right (sub-issues), one undo step", async () => {
      connect(true);
      board.pasteFrom(ISSUE, [], center);
      const [a] = links();
      const ref = (k: string) => ({ url: `https://linear.app/acme/issue/${k}/x` });
      board.placeIssueLinks(a!.id, [ref("ACM-1"), ref("ACM-2")], [ref("ACM-3")]);
      const made = links().slice(1);
      expect(made.map((e) => e.url)).toEqual([
         ref("ACM-1").url,
         ref("ACM-2").url,
         ref("ACM-3").url,
      ]);
      for (const e of made) expect(e).toMatchObject({ display: "card", ...LINK_CARD_ISSUE });
      expect(made[0]!.x + made[0]!.w).toBeLessThan(a!.x);
      expect(made[1]!.x).toBe(made[0]!.x);
      expect(made[2]!.x).toBeGreaterThan(a!.x + a!.w);
      expect(board.ui.get().selection).toEqual(made.map((e) => e.id));
      await settled();
      board.undo();
      expect(links().map((e) => e.id)).toEqual([a!.id]);
   });
});

describe("GitHub PR links", () => {
   const PR = "https://github.com/acme/widgets/pull/42";

   it("a pasted PR URL gets the PR card size while gh is signed in, and no page preview", async () => {
      store.setPrLookup(true);
      board.pasteFrom(PR, [], center);
      expect(links()[0]).toMatchObject(LINK_CARD_PR);
      await settled();
      expect(links()[0]!.preview).toBeUndefined();
      expect(board.openIssuePreview(links()[0]!.id)).toBe(true);
   });

   it("stays a page link without gh", async () => {
      board.pasteFrom(PR, [], center);
      expect(links()[0]).toMatchObject(LINK_CARD);
      expect(board.openIssuePreview(links()[0]!.id)).toBe(false);
      await settled();
   });

   it("an old card at the page card size shrinks once; a resized one stays", () => {
      board.pasteFrom(PR, [], center);
      board.pasteFrom(PR, [], { x: 5000, y: 5000 });
      const [a, b] = links();
      store.apply([{ op: "update", id: b!.id, patch: { w: 400, h: 280 } }]);
      store.setPrLookup(true);
      store.fitLiveCard(a!.id);
      store.fitLiveCard(b!.id);
      expect(links()[0]).toMatchObject(LINK_CARD_PR);
      expect(links()[1]).toMatchObject({ w: 400, h: 280 });
      store.apply([{ op: "update", id: a!.id, patch: { ...LINK_CARD_PLAIN } }]);
      store.fitLiveCard(a!.id);
      expect(links()[0]).toMatchObject(LINK_CARD_PR);
   });
});
