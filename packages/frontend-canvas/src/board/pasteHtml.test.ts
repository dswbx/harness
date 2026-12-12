// @vitest-environment happy-dom
import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_STYLE } from "../doc/look";
import { makeShape } from "../doc/make";
import { CanvasStore } from "../store";
import { Board } from "./board";

// HTML on the clipboard onto the board: marks become a text element with runs.

let store: CanvasStore;
let board: Board;

beforeEach(async () => {
   const mock = new MockTransport([], []);
   const sid = await new HarnessClient(mock).createSession({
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
const center = { x: 300, y: 200 };

describe("paste html", () => {
   it("marks make a text element with runs, one undo step", () => {
      const html = "<p>Pack <b>warm</b> socks</p><p><i>Two</i> pairs</p>";
      expect(board.pasteFrom("Pack warm socks\nTwo pairs", [], center, html)).not.toBeNull();
      expect(els()).toHaveLength(1);
      expect(els()[0]).toMatchObject({
         type: "text",
         text: "Pack warm socks\nTwo pairs",
         weight: "normal",
         runs: [
            { text: "Pack " },
            { text: "warm", bold: true },
            { text: " socks\n" },
            { text: "Two", italic: true },
            { text: " pairs" },
         ],
      });
      expect(board.ui.get().selection).toEqual([els()[0]!.id]);
      board.undo();
      expect(els()).toEqual([]);
   });

   it("all text bold becomes the bold weight, no runs", () => {
      board.pasteFrom("Loud", [], center, "<strong>Loud</strong>");
      const [t] = els();
      expect(t).toMatchObject({ type: "text", text: "Loud", weight: "bold" });
      expect("runs" in t!).toBe(false);
   });

   it("html without marks is a plain paste: nothing for the board", () => {
      expect(board.pasteFrom("just words", [], center, "<p>just words</p>")).toBeNull();
      expect(els()).toEqual([]);
   });

   it("a pasted url still makes a link, even with styled html", () => {
      const url = "https://example.test/garden-plans";
      expect(board.pasteFrom(url, [], center, `<b><a href="${url}">${url}</a></b>`)).not.toBeNull();
      expect(els().map((e) => e.type)).toEqual(["link"]);
   });

   it("copied elements win over html, and keep their runs", async () => {
      const r = {
         ...makeShape("rect", { x: 0, y: 0, w: 100, h: 80 }, DEFAULT_STYLE),
         label: "Hi there",
         runs: [{ text: "Hi ", bold: true }, { text: "there" }],
      };
      board.apply([{ op: "create", element: r as never }]);
      board.select([r.id]);
      const text = board.copy()!;
      expect(board.copyHtml()).toBe("<p><b>Hi </b>there</p>");
      await board.pasteFrom(text, [], center, "<p><b>other</b></p>");
      expect(els().map((e) => e.type)).toEqual(["rect", "rect"]);
      expect(els()[1]).toMatchObject({
         label: "Hi there",
         runs: [{ text: "Hi ", bold: true }, { text: "there" }],
      });
   });
});
