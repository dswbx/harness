import { describe, expect, it } from "vitest";
import type { CanvasElement } from "../doc/schema";
import { minimapColor, parseMinimapOpen } from "./minimapState";

describe("parseMinimapOpen", () => {
   it("reads its own format; missing or bad data is closed", () => {
      expect(parseMinimapOpen("true")).toBe(true);
      expect(parseMinimapOpen("false")).toBe(false);
      expect(parseMinimapOpen(null)).toBe(false);
      expect(parseMinimapOpen("{")).toBe(false);
      expect(parseMinimapOpen('"on"')).toBe(false);
   });
});

describe("minimapColor", () => {
   const el = (type: CanvasElement["type"], style = {}) =>
      ({ id: "a", type, x: 0, y: 0, w: 10, h: 10, style }) as unknown as CanvasElement;
   it("shapes and texts take their color; other elements a neutral grey; arrow ends nothing", () => {
      expect(minimapColor(el("rect", { color: "blue" }))).toContain("var(--cv-blue)");
      expect(minimapColor(el("text"))).toContain("var(--cv-white)");
      expect(minimapColor(el("note"))).toContain("var(--muted-foreground)");
      expect(minimapColor(undefined)).toBe("transparent");
   });
});
