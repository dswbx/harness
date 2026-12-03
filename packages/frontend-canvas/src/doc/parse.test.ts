import { describe, expect, it } from "vitest";
import v1 from "./fixtures/v1.json?raw";
import v1Links from "./fixtures/v1-links.json?raw";
import { emptyDoc, parse, serialize } from "./parse";
import { ELEMENT_SCHEMAS } from "./schema";

const doc = (elements: unknown[], version: unknown = 1) => JSON.stringify({ version, elements });
const rect = {
   id: "r1",
   type: "rect",
   x: 0,
   y: 0,
   w: 10,
   h: 10,
   style: {},
   createdAt: 1,
   createdBy: "user",
   label: "",
};

describe("parse", () => {
   it("loads the committed v1 file (old data must keep loading)", () => {
      const r = parse(v1);
      if (!r.ok) throw new Error(r.error);
      expect(r.doc.version).toBe(1);
      // Every type but `link`, which came later in version 1 (an addition: no version bump).
      expect(new Set(r.doc.elements.map((e) => e.type))).toEqual(
         new Set(Object.keys(ELEMENT_SCHEMAS).filter((t) => t !== "link")),
      );
      expect(r.doc.elements.find((e) => e.id === "t1")?.measured).toEqual({ w: 260, h: 58 });
   });

   it("loads link elements: a card with its preview, a chip, a page that could not be read", () => {
      const r = parse(v1Links);
      if (!r.ok) throw new Error(r.error);
      const links = r.doc.elements.filter((e) => e.type === "link");
      expect(
         links.map((e) => [e.id, e.display, e.preview?.title ?? e.preview?.error ?? null]),
      ).toEqual([
         ["link1", "card", "Growing tomatoes on a balcony"],
         ["link2", "link", null],
         ["link3", "card", "could not read the page: HTTP 404"],
      ]);
      expect(parse(serialize(r.doc))).toEqual(r);
   });

   it("round-trips through serialize", () => {
      const r = parse(v1);
      if (!r.ok) throw new Error(r.error);
      expect(parse(serialize(r.doc))).toEqual(r);
      expect(parse(serialize(emptyDoc()))).toEqual({ ok: true, doc: emptyDoc() });
   });

   it("keeps fields it does not know", () => {
      const r = parse(doc([{ ...rect, later: { a: 1 } }]));
      expect(r.ok && (r.doc.elements[0] as unknown as { later: unknown }).later).toEqual({ a: 1 });
   });

   it.each([
      ["not JSON", "{", "not valid JSON"],
      ["not an object", "[]", "not a JSON object"],
      ["no version", JSON.stringify({ elements: [] }), "no valid version"],
      ["a newer version", doc([], 2), "newer app version"],
      ["no elements", JSON.stringify({ version: 1 }), "/"],
      [
         "an unknown type",
         doc([{ ...rect, type: "blob" }]),
         '/elements/0: unknown element type "blob"',
      ],
      ["a missing field", doc([{ ...rect, label: undefined }]), "/elements/0: rect"],
      [
         "a link with an unknown display",
         doc([{ ...rect, type: "link", url: "https://example.test/", display: "big" }]),
         "/elements/0: link /display",
      ],
      [
         "a link without a url",
         doc([{ ...rect, type: "link", url: "", display: "card" }]),
         "/elements/0: link /url",
      ],
      ["a wrong field", doc([{ ...rect, w: -1 }]), "/elements/0: rect /w"],
      ["a duplicate id", doc([rect, rect]), "/elements/1: duplicate id r1"],
      [
         "a bad arrow end",
         doc([{ ...rect, type: "arrow", from: {}, to: { x: 0, y: 0 }, bend: 0, heads: "end" }]),
         "/elements/0: arrow",
      ],
   ])("refuses %s", (_, text, error) => {
      const r = parse(text);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error).toContain(error);
   });
});
