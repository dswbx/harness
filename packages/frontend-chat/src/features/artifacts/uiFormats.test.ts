import { describe, expect, it } from "vitest";
import { uiFormats } from "./uiFormats";

const read = async (b: Promise<Blob>) => (await b).text();

describe("uiFormats", () => {
   it("offers the HTML of an Html root", async () => {
      const [f] = uiFormats("x", { type: "Html", props: { html: "<b>hi</b>" } });
      expect(f?.file).toBe("x.html");
      expect(await read(f!.blob())).toBe("<b>hi</b>");
   });
   it("offers the rows of a Table root, with cells as text", async () => {
      const formats = uiFormats("x", {
         type: "Table",
         props: { columns: ["A"], rows: [[{ text: "1", tone: "good" }], { cells: ["2"] }] },
      });
      expect(formats.map((f) => f.label)).toEqual(["Markdown", "CSV", "TSV"]);
      expect(await read(formats[1]!.blob())).toBe("A\n1\n2");
   });
   it("offers the data of a Chart root", async () => {
      const [f] = uiFormats("x", {
         type: "Chart",
         props: { x: "m", series: [{ key: "n" }], data: [{ m: "Jan", n: 3, skip: 1 }] },
      });
      expect(await read(f!.blob())).toBe("m,n\nJan,3");
   });
   it("has nothing else for other roots", () => {
      expect(uiFormats("x", { type: "Card", props: {} })).toEqual([]);
   });
});
