import { describe, expect, it } from "vitest";
import { elementError, parseValue } from "./parse";
import { ICON_ANCHORS } from "./schema";
import {
   alignOfSpot,
   iconInline,
   iconOffset,
   iconSizes,
   labelLayout,
   labelSpot,
   type ShapeElement,
   shapeIconOf,
} from "./shapeIcon";

const shape = (fields: Partial<ShapeElement> = {}, type: "rect" | "ellipse" = "rect") =>
   ({
      id: "a",
      type,
      x: 0,
      y: 0,
      w: 200,
      h: 100,
      style: {},
      createdAt: 1,
      createdBy: "user",
      label: "API",
      ...fields,
   }) as ShapeElement;

describe("shape label place", () => {
   it("is centered by default, and every spot round-trips through align and valign", () => {
      expect(labelSpot(shape())).toBe("center");
      for (const spot of ICON_ANCHORS) expect(labelSpot(shape(alignOfSpot(spot)))).toBe(spot);
      expect(alignOfSpot("bottom-left")).toEqual({ align: "start", valign: "bottom" });
   });

   it("lays the label out by its spot; an inline icon at the center goes above it", () => {
      const l = labelLayout(shape({ align: "end", valign: "top" }), false);
      expect(l).toMatchObject({ justifyContent: "flex-end", alignItems: "flex-start" });
      expect(l.textAlign).toBe("right");
      expect(labelLayout(shape(), true).flexDirection).toBe("column");
      expect(labelLayout(shape({ align: "start" }), true).flexDirection).toBe("row");
   });
});

describe("shape icon", () => {
   it("has none without a name, and defaults: top-left, inside, no shape, no fill", () => {
      expect(shapeIconOf(shape())).toBeNull();
      expect(shapeIconOf(shape({ icon: "server" }))).toEqual({
         name: "server",
         at: "top-left",
         place: "inside",
         shape: "none",
         fill: "none",
      });
      // The center is always inside.
      expect(
         shapeIconOf(shape({ icon: "server", iconAt: "center", iconPlace: "edge" }))?.place,
      ).toBe("inside");
   });

   it("sits in the label's line only inside, at the label's spot", () => {
      expect(iconInline(shape({ icon: "lock", iconAt: "left", align: "start" }))).toBe(true);
      expect(iconInline(shape({ icon: "lock", iconAt: "center" }))).toBe(true);
      expect(iconInline(shape({ icon: "lock", iconAt: "left" }))).toBe(false);
      expect(
         iconInline(shape({ icon: "lock", iconAt: "left", align: "start", iconPlace: "edge" })),
      ).toBe(false);
   });

   it("grows with the label size; a shape around it is bigger than the bare glyph", () => {
      const bare = iconSizes("m", "none");
      const ring = iconSizes("m", "circle");
      expect(ring.box).toBeGreaterThan(bare.box);
      expect(ring.glyph).toBeLessThan(ring.box);
      expect(iconSizes("xl", "none").box).toBeGreaterThan(bare.box);
   });

   it("is placed inside, on the edge or outside of the box", () => {
      const at = (fields: Partial<ShapeElement>, type?: "rect" | "ellipse") => {
         const el = shape({ icon: "check", ...fields }, type);
         return iconOffset(el, shapeIconOf(el)!, 30);
      };
      // Inside: in from the edge past the stroke (s = 2 px).
      expect(at({ iconAt: "top-left" })).toEqual({ x: 10, y: 10 });
      expect(at({ iconAt: "bottom-right" })).toEqual({ x: 160, y: 60 });
      // On the edge: centered on the corner.
      expect(at({ iconAt: "top-right", iconPlace: "edge" })).toEqual({ x: 185, y: -15 });
      expect(at({ iconAt: "top", iconPlace: "edge" })).toEqual({ x: 85, y: -15 });
      // Outside: a corner's icon is flush with the side, above; an edge's goes out from it.
      expect(at({ iconAt: "top-left", iconPlace: "outside" })).toEqual({ x: 0, y: -36 });
      expect(at({ iconAt: "right", iconPlace: "outside" })).toEqual({ x: 206, y: 35 });
      // An ellipse's corner is on its curve, not its box.
      const e = at({ iconAt: "top-right", iconPlace: "edge" }, "ellipse");
      expect(e.x).toBeCloseTo(100 + 100 * Math.SQRT1_2 - 15);
      expect(e.y).toBeCloseTo(50 - 50 * Math.SQRT1_2 - 15);
   });
});

describe("shape icon fields in the document", () => {
   const base = {
      id: "a",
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

   it("are optional: a rect without them (an older board) still loads", () => {
      expect(parseValue({ version: 1, elements: [base] }).ok).toBe(true);
   });

   it("are checked: a new board with them loads, a bad value is refused", () => {
      const full = {
         ...base,
         align: "start",
         valign: "bottom",
         icon: "database",
         iconAt: "top-right",
         iconPlace: "edge",
         iconShape: "circle",
         iconFill: "solid",
      };
      expect(elementError(full)).toBeNull();
      expect(elementError({ ...full, type: "ellipse" })).toBeNull();
      expect(elementError({ ...base, iconAt: "corner" })).toMatch(/rect/);
      expect(elementError({ ...base, valign: "center" })).toMatch(/rect/);
      expect(
         elementError({
            ...base,
            type: "icon",
            name: "server",
            shape: "circle",
            labelAt: "bottom",
         }),
      ).toBeNull();
      expect(elementError({ ...base, type: "icon", name: "server", shape: "star" })).toMatch(
         /icon/,
      );
   });
});
