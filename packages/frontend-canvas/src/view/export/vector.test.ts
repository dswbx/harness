import { describe, expect, it } from "vitest";
import { paintOf, parseCssColor, vectorSvg } from "./vector";

describe("parseCssColor", () => {
   it("reads the forms computed styles give", () => {
      expect(parseCssColor("rgb(255, 0, 10)")).toEqual([255, 0, 10, 255]);
      expect(parseCssColor("rgba(0, 0, 0, 0.5)")).toEqual([0, 0, 0, 127.5]);
      expect(parseCssColor("color(srgb 1 0.5 0 / 0.25)")).toEqual([255, 127.5, 0, 63.75]);
      expect(parseCssColor("transparent")).toEqual([0, 0, 0, 0]);
      expect(parseCssColor("oklch(0.5 0.1 200)")).toBeNull();
      expect(parseCssColor("rgb(1, 2)")).toBeNull();
   });
});

describe("paintOf", () => {
   it("is hex with an opacity, none when transparent", () => {
      expect(paintOf(255, 0, 16, 255)).toEqual({ color: "#ff0010", opacity: 1 });
      expect(paintOf(0, 0, 0, 127.5)).toEqual({ color: "#000000", opacity: 0.5 });
      expect(paintOf(9, 9, 9, 0).color).toBe("none");
   });
});

describe("vectorSvg", () => {
   it("moves groups to the box's corner, with a ground and plain attributes", () => {
      const xml = vectorSvg({
         width: 120,
         height: 80,
         ox: -10,
         oy: 5,
         ground: { color: "#ffffff", opacity: 1 },
         groups: [
            {
               x: 0,
               y: 20,
               shapes: [{ tag: "rect", attrs: { width: "10", height: "10", fill: "#ff0000" } }],
            },
         ],
      });
      expect(xml).toContain('width="120" height="80" viewBox="0 0 120 80"');
      expect(xml).toContain('<rect width="100%" height="100%" fill="#ffffff"/>');
      expect(xml).toContain('<g transform="translate(10 15)">');
      expect(xml).toContain('<rect width="10" height="10" fill="#ff0000"/>');
   });

   it("copies shapes only, escapes values and leaves the ground out when transparent", () => {
      const xml = vectorSvg({
         width: 10,
         height: 10,
         ox: 0,
         oy: 0,
         ground: null,
         groups: [
            {
               x: 0,
               y: 0,
               shapes: [
                  { tag: "script", attrs: {} },
                  { tag: "path", attrs: { d: 'M0 0"/><script>', onload: "x", "on:x": "y" } },
               ],
            },
         ],
      });
      expect(xml).not.toContain("<script");
      expect(xml).toContain('d="M0 0&quot;/&gt;&lt;script&gt;"');
      expect(xml).not.toContain('width="100%"');
      expect(xml).not.toContain("on:x");
      expect(xml).not.toContain("onload");
   });
});
