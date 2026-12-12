import { beforeEach, describe, expect, it, vi } from "vitest";
import { boardOptionsStore, setBoardOptions } from "../board/boardOptions";
import type { CanvasElement } from "../doc/schema";
import { minimapColor, minimapStore, parseMinimapOpen, seedMinimapOption } from "./minimapState";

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

describe("seedMinimapOption", () => {
   beforeEach(() => {
      const m = new Map<string, string>();
      vi.stubGlobal("localStorage", {
         get length() {
            return m.size;
         },
         key: (i: number) => [...m.keys()][i] ?? null,
         getItem: (k: string) => m.get(k) ?? null,
         setItem: (k: string, v: string) => void m.set(k, v),
         removeItem: (k: string) => void m.delete(k),
      });
   });

   it("takes the open state of the Session's old key while the options were never written", () => {
      minimapStore("s-old").set(true);
      seedMinimapOption("s-old");
      expect(boardOptionsStore.get().minimap).toBe(true);
      // The old key stays.
      expect(minimapStore("s-old").has()).toBe(true);
   });

   it("leaves written options alone", () => {
      minimapStore("s-old2").set(true);
      setBoardOptions({ minimap: false });
      seedMinimapOption("s-old2");
      expect(boardOptionsStore.get().minimap).toBe(false);
   });

   it("does nothing without an old value", () => {
      seedMinimapOption("s-none");
      expect(boardOptionsStore.has()).toBe(false);
   });
});
