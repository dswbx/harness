import { describe, expect, it } from "vitest";
import { cameraFor } from "../board/camera";
import { shownBox } from "../doc/pin";
import type { CanvasDoc, CanvasElement } from "../doc/schema";
import {
   DEFAULT_FINDER,
   finderHits,
   finderList,
   finderMatches,
   finderTitle,
   parseFinderPrefs,
   shortAge,
} from "./search";

const base = (id: string, createdAt: number) => ({
   id,
   x: 0,
   y: 0,
   w: 100,
   h: 50,
   style: {},
   createdAt,
   createdBy: "user",
});
const rect = (id: string, label: string, at: number): CanvasElement => ({
   ...base(id, at),
   type: "rect",
   label,
});
const text = (id: string, value: string, at: number): CanvasElement => ({
   ...base(id, at),
   type: "text",
   text: value,
   fontSize: 20,
   weight: "normal",
   align: "start",
});
const arrow = (id: string, label: string, at: number): CanvasElement => ({
   ...base(id, at),
   type: "arrow",
   from: { element: "r1" },
   to: { x: 300, y: 0 },
   bend: 0,
   heads: "end",
   label,
});
const pin = (id: string, title: string, at: number, anchor = { element: "r1" }): CanvasElement => ({
   ...base(id, at),
   w: 24,
   h: 24,
   type: "pin",
   threadId: `t-${id}`,
   anchor,
   title,
});
const file: CanvasElement = {
   ...base("f1", 5),
   type: "file",
   path: "canvas/files/packing-list.pdf",
   name: "packing-list.pdf",
   size: 10,
   mime: "application/pdf",
};

const doc: CanvasDoc = {
   version: 1,
   elements: [
      rect("r1", "Campsite", 10),
      text("t1", "Bring the tent\nand stakes", 30),
      arrow("a1", "drive to", 20),
      pin("p1", "Which tent?", 40),
      file,
      rect("r2", "", 30),
   ],
};
const ids = (els: CanvasElement[]) => els.map((e) => e.id);

describe("finderList", () => {
   it("lists all elements newest first; the same time: the one on top first", () => {
      expect(ids(finderList(doc, "all", ""))).toEqual(["p1", "r2", "t1", "a1", "r1", "f1"]);
   });

   it("filters chats (pins) and elements (everything else)", () => {
      expect(ids(finderList(doc, "chats", ""))).toEqual(["p1"]);
      expect(ids(finderList(doc, "elements", ""))).toEqual(["r2", "t1", "a1", "r1", "f1"]);
   });

   it("searches labels, text, arrow labels and pin titles, case-insensitive", () => {
      expect(ids(finderList(doc, "all", "TENT"))).toEqual(["p1", "t1"]);
      expect(ids(finderList(doc, "all", "camp"))).toEqual(["r1"]);
      expect(ids(finderList(doc, "all", "drive"))).toEqual(["a1"]);
      expect(ids(finderList(doc, "elements", "tent"))).toEqual(["t1"]);
      // v1 searches shape and text content only, not file names.
      expect(ids(finderList(doc, "all", "packing"))).toEqual([]);
   });

   it("trims the query; a blank query matches all", () => {
      expect(finderMatches(doc.elements[0]!, "  campsite ")).toBe(true);
      expect(finderMatches(doc.elements[0]!, "   ")).toBe(true);
   });
});

describe("finderHits", () => {
   it("gives the matching ids, none for a blank query", () => {
      expect(finderHits(doc, "tent")).toEqual(["t1", "p1"]);
      expect(finderHits(doc, " ")).toEqual([]);
   });
});

describe("finderTitle", () => {
   it("is the text on one line, else the name or the type", () => {
      expect(finderTitle(doc.elements[1]!)).toBe("Bring the tent and stakes");
      expect(finderTitle(file)).toBe("packing-list.pdf");
      expect(finderTitle(rect("x", " ", 1))).toBe("Rectangle");
      expect(finderTitle(pin("y", "", 1))).toBe("Side chat");
   });
});

describe("notes in the Finder", () => {
   const note: CanvasElement = { ...base("n", 9), type: "note", path: "canvas/note-a.md" };
   const texts: Record<string, string> = { "canvas/note-a.md": "\n## Snacks\n\n- [ ] trail mix" };
   const noteText = (p: string) => texts[p];

   it("are found by their Markdown once it was read, and titled by its first line", () => {
      const d: CanvasDoc = { version: 1, elements: [rect("r", "Tent", 1), note] };
      expect(finderMatches(note, "TRAIL", noteText)).toBe(true);
      expect(finderMatches(note, "trail")).toBe(false);
      expect(finderList(d, "elements", "trail", noteText).map((e) => e.id)).toEqual(["n"]);
      expect(finderHits(d, "mix", noteText)).toEqual(["n"]);
      expect(finderTitle(note, noteText)).toBe("Snacks");
      // Not read yet: the file name.
      expect(finderTitle(note)).toBe("note-a.md");
   });
});

describe("shownBox", () => {
   it("is the element's box, a text's measured size first", () => {
      expect(shownBox(doc, doc.elements[0]!)).toEqual({ x: 0, y: 0, w: 100, h: 50 });
      const sizes = new Map([["r1", { w: 120, h: 60 }]]);
      expect(shownBox(doc, doc.elements[0]!, sizes)).toEqual({ x: 0, y: 0, w: 100, h: 50 });
      const e = doc.elements[0]!;
      const t = {
         ...(e as object),
         type: "text",
         text: "",
         fontSize: 16,
         weight: "normal",
         align: "start",
      } as CanvasElement;
      expect(shownBox(doc, t, sizes)).toEqual({ x: 0, y: 0, w: 120, h: 60 });
   });

   it("for a pin: what it is pinned to, else the pin itself", () => {
      expect(shownBox(doc, pin("p", "", 1))).toEqual({ x: 0, y: 0, w: 100, h: 50 });
      const area = { area: { x: 5, y: 6, w: 70, h: 80 } };
      expect(shownBox(doc, pin("p", "", 1, area as never))).toEqual(area.area);
      const gone = shownBox(doc, pin("p", "", 1, { element: "nope" }));
      expect(gone.w).toBeGreaterThan(0);
   });
});

describe("shortAge", () => {
   const now = new Date(2026, 5, 15, 12).getTime();
   it("is short", () => {
      expect(shortAge(now - 10_000, now)).toBe("now");
      expect(shortAge(now - 5 * 60_000, now)).toBe("5m");
      expect(shortAge(now - 3 * 3_600_000, now)).toBe("3h");
      expect(shortAge(now - 4 * 86_400_000, now)).toBe("4d");
      expect(shortAge(now + 60_000, now)).toBe("now");
   });
   it("is a date after four weeks, with the year when not this year", () => {
      expect(shortAge(new Date(2026, 0, 12).getTime(), now, "en-GB")).toBe("12 Jan");
      expect(shortAge(new Date(2025, 9, 12).getTime(), now, "en-GB")).toBe("12 Oct 2025");
   });
});

describe("parseFinderPrefs", () => {
   it("reads its own format; missing or bad data is the default", () => {
      expect(parseFinderPrefs('{"open":true,"filter":"chats"}')).toEqual({
         open: true,
         filter: "chats",
      });
      expect(parseFinderPrefs(null)).toEqual(DEFAULT_FINDER);
      expect(parseFinderPrefs("{")).toEqual(DEFAULT_FINDER);
      expect(parseFinderPrefs('{"open":1,"filter":"all"}')).toEqual(DEFAULT_FINDER);
      expect(parseFinderPrefs('{"open":true,"filter":"notes"}')).toEqual(DEFAULT_FINDER);
   });
});

describe("cameraFor", () => {
   it("centers the boxes, as large as fits, but no closer than maxZoom", () => {
      const room = { w: 1000, h: 800 };
      const cam = cameraFor([{ x: 100, y: 100, w: 100, h: 50 }], room, { pad: 100, maxZoom: 1 });
      expect(cam).toEqual({ x: 500 - 150, y: 400 - 125, zoom: 1 });
      const big = cameraFor([{ x: 0, y: 0, w: 1600, h: 100 }], room, { pad: 100, maxZoom: 1 });
      expect(big?.zoom).toBe(0.5);
      expect(cameraFor([], room, { pad: 0, maxZoom: 1 })).toBeNull();
   });

   it("centers in a part of the board, with less room around in a small part", () => {
      const part = { x: 400, y: 0, w: 300, h: 600 };
      const cam = cameraFor([{ x: 0, y: 0, w: 200, h: 40 }], part, { pad: 120, maxZoom: 1 });
      expect(cam).toEqual({ x: 400 + 150 - 100, y: 300 - 20, zoom: 1 });
   });
});
