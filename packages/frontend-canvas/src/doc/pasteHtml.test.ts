// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { hasMarks, pasteLines, plainLines } from "./pasteHtml";

describe("pasteLines", () => {
   it("keeps bold, italic, underline and strikethrough", () => {
      expect(
         pasteLines(
            "<p>a <b>b</b> <em>c</em> <u>d</u> <s>e</s> <del>f</del> <strong><i>g</i></strong></p>",
         ),
      ).toEqual([
         [
            { text: "a " },
            { text: "b", bold: true },
            { text: " " },
            { text: "c", italic: true },
            { text: " " },
            { text: "d", underline: true },
            { text: " " },
            { text: "e", strike: true },
            { text: " " },
            { text: "f", strike: true },
            { text: " " },
            { text: "g", bold: true, italic: true },
         ],
      ]);
   });

   it("reads marks from inline styles, and a style can turn one off", () => {
      expect(
         pasteLines(
            '<span style="font-weight:700">a</span><span style="font-style:italic;text-decoration:underline line-through">b</span><b style="font-weight:normal">c</b>',
         ),
      ).toEqual([
         [
            { text: "a", bold: true },
            { text: "b", italic: true, underline: true, strike: true },
            { text: "c" },
         ],
      ]);
   });

   it("drops fonts, colors, links, images and scripts, keeps their text", () => {
      expect(
         pasteLines(
            '<div style="font-family:Comic Sans;color:red;font-size:40px">hi <a href="https://x.test">link</a><img src="x.png"><script>evil()</script><style>p{}</style></div>',
         ),
      ).toEqual([[{ text: "hi link" }]]);
   });

   it("turns blocks and <br> into lines, trims white space and the empty ends", () => {
      expect(pasteLines("<p>one</p><p>two<br>three</p><ul><li>four</li></ul>")).toEqual([
         [{ text: "one" }],
         [{ text: "two" }],
         [{ text: "three" }],
         [{ text: "four" }],
      ]);
      expect(pasteLines("<div>\n  a\n  b  </div>")).toEqual([[{ text: "a b" }]]);
      expect(pasteLines("<br><br>")).toEqual([]);
   });

   it("keeps white space in <pre> and white-space: pre, trims nothing there", () => {
      expect(pasteLines("<pre>x\n  y  </pre>")).toEqual([[{ text: "x" }], [{ text: "  y  " }]]);
      expect(pasteLines('<div style="white-space:pre">a  b\n c</div>')).toEqual([
         [{ text: "a  b" }],
         [{ text: " c" }],
      ]);
   });

   it("separates table cells by a tab and rows by lines", () => {
      expect(
         pasteLines(
            "<table><tr><td>a</td><td><b>b</b></td></tr><tr><th>c</th><td>d</td></tr></table>",
         ),
      ).toEqual([
         [{ text: "a" }, { text: "\t" }, { text: "b", bold: true }],
         [{ text: "c" }, { text: "\t" }, { text: "d" }],
      ]);
   });

   it("says whether any run has a mark", () => {
      expect(hasMarks(pasteLines("<p>a <b>b</b></p>"))).toBe(true);
      expect(hasMarks(pasteLines("<p>a  b</p>"))).toBe(false);
   });
});

describe("plainLines", () => {
   it("splits on any line break, keeping empty lines", () => {
      expect(plainLines("a\r\nb\n\nc")).toEqual([
         [{ text: "a" }],
         [{ text: "b" }],
         [],
         [{ text: "c" }],
      ]);
      expect(plainLines("")).toEqual([[]]);
   });
});
