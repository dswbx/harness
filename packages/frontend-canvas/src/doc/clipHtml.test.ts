import { describe, expect, it } from "vitest";
import { elementsHtml } from "./clipHtml";
import type { CanvasElement } from "./schema";

const text = (t: string, extra: object = {}) =>
   ({
      id: "t",
      type: "text",
      x: 0,
      y: 0,
      w: 0,
      h: 20,
      text: t,
      weight: "normal",
      ...extra,
   }) as unknown as CanvasElement;
const rect = (label: string, extra: object = {}) =>
   ({
      id: "r",
      type: "rect",
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      label,
      ...extra,
   }) as unknown as CanvasElement;

describe("elementsHtml", () => {
   it("runs as marks and sizes, one paragraph per element", () => {
      const html = elementsHtml([
         text("Hello brave world", {
            runs: [
               { text: "Hello ", bold: true, italic: true },
               { text: "brave", underline: true, strike: true, size: "l" },
               { text: " world" },
            ],
         }),
         rect("Plain"),
      ]);
      expect(html).toBe(
         '<p><b><i>Hello </i></b><span style="font-size:30px"><u><s>brave</s></u></span> world</p><p>Plain</p>',
      );
   });

   it("escapes html, turns line breaks into br, a bold text element is all bold", () => {
      expect(elementsHtml([text("a<b>&\nc", { weight: "bold" })])).toBe(
         "<p><b>a&lt;b&gt;&amp;<br>c</b></p>",
      );
   });

   it("stale runs are ignored; no text gives null", () => {
      expect(elementsHtml([rect("New", { runs: [{ text: "Old", bold: true }] })])).toBe(
         "<p>New</p>",
      );
      expect(elementsHtml([rect("")])).toBeNull();
   });
});
