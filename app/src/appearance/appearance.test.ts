import { describe, expect, it } from "vitest";
import {
   type Appearance,
   applyAppearance,
   cleanFont,
   DEFAULT_APPEARANCE,
   filterThemes,
   mapFontStack,
   modeVars,
   normalize,
   parseAppearance,
   resolveVars,
   rolledBack,
   serializeAppearance,
   stepIndex,
   swatch,
   THEMES,
} from "./appearance";
import { PRESETS } from "./presets";

const a = (p: Partial<Appearance>): Appearance => ({ ...DEFAULT_APPEARANCE, ...p });

describe("load / save", () => {
   it("defaults when empty or bad JSON", () => {
      expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE);
      expect(parseAppearance("{nope")).toEqual(DEFAULT_APPEARANCE);
      expect(parseAppearance("42")).toEqual(DEFAULT_APPEARANCE);
   });

   it("round-trips", () => {
      const v = a({
         theme: "claude",
         mode: "dark",
         font: "inter",
         mono: "geist-mono",
         fontSize: 16,
         chatFontSize: 15,
         leading: "loose",
         flow: "airy",
      });
      expect(parseAppearance(serializeAppearance(v))).toEqual(v);
   });

   it("falls back per field and clamps size", () => {
      expect(
         normalize({ theme: "nope", mode: "dim", font: "comic", mono: "inter", fontSize: 40 }),
      ).toEqual(a({ fontSize: 18 }));
      expect(normalize({ theme: "toString", fontSize: 3 })).toEqual(a({ fontSize: 12 }));
      expect(normalize({ fontSize: 15.6, font: "system" })).toEqual(
         a({ fontSize: 16, font: "system" }),
      );
      expect(normalize({ fontSize: "16" }).fontSize).toBe(14);
      expect(normalize({ chatFontSize: 99, leading: "huge", flow: 2 })).toEqual(
         a({ chatFontSize: 18 }),
      );
      expect(normalize({ codeFontSize: 99 }).codeFontSize).toBe(24);
      expect(normalize({ codeFontSize: 3 }).codeFontSize).toBe(9);
   });

   it("custom fonts: trimmed, stripped, limited", () => {
      expect(
         normalize({
            font: "custom",
            mono: "custom",
            customFont: "  Berkeley Mono, monospace ",
            customMono: 42,
         }),
      ).toEqual(a({ font: "custom", mono: "custom", customFont: "Berkeley Mono, monospace" }));
      expect(normalize({ customFont: "x; } body { color: red" }).customFont).toBe(
         "x  body  color: red",
      );
      expect(normalize({ customFont: "a".repeat(500) }).customFont).toHaveLength(200);
      expect(cleanFont("Foo ")).toBe("Foo ");
   });
});

describe("layout", () => {
   it("keeps a known layout and defaults old or bad data to flat", () => {
      expect(normalize({ layout: "islands" }).layout).toBe("islands");
      expect(normalize({ layout: "cards" }).layout).toBe("flat");
      // Appearance stored before the layout setting existed.
      expect(parseAppearance(JSON.stringify({ theme: "harness", mode: "dark" }))).toEqual(
         a({ mode: "dark", layout: "flat" }),
      );
   });
});

describe("terminal", () => {
   it("normalizes font and clamps size to its own range", () => {
      expect(normalize({ terminalFont: "inter", terminalFontSize: 40 })).toEqual(
         a({ terminalFontSize: 24 }),
      );
      expect(normalize({ terminalFont: "geist-mono", terminalFontSize: 9 })).toEqual(
         a({ terminalFont: "geist-mono", terminalFontSize: 9 }),
      );
      expect(normalize({ terminalFont: "custom", customTerminalFont: " Iosevka; " })).toEqual(
         a({ terminalFont: "custom", customTerminalFont: "Iosevka" }),
      );
   });

   it("sets --terminal-font only when it differs from the Mono font", () => {
      expect(resolveVars(DEFAULT_APPEARANCE, false)["--terminal-font"]).toBeUndefined();
      expect(
         resolveVars(a({ terminalFont: "jetbrains-mono", terminalFontSize: 14 }), false),
      ).toMatchObject({
         "--terminal-font": '"JetBrains Mono Variable", ui-monospace, monospace',
         "--terminal-font-size": "14px",
      });
   });
});

describe("resolveVars", () => {
   it("default theme sets only sizes and chat rhythm", () => {
      const chat = {
         "--chat-font-size": "14px",
         "--chat-leading": "1.6",
         "--chat-flow": "1.25em",
         "--terminal-font-size": "12px",
         "--code-font-size": "12px",
      };
      expect(resolveVars(a({ theme: "default" }), false)).toEqual({
         "--app-font-size": "14px",
         ...chat,
      });
      expect(
         resolveVars(a({ theme: "default", font: "geist", mono: "system", fontSize: 13 }), true),
      ).toEqual({
         "--font-sans": '"Geist Variable", ui-sans-serif, system-ui, -apple-system, sans-serif',
         "--font-mono": "ui-monospace, monospace",
         "--app-font-size": "13px",
         ...chat,
      });
      expect(
         resolveVars(a({ chatFontSize: 16, leading: "regular", flow: "airy" }), false),
      ).toMatchObject({
         "--chat-font-size": "16px",
         "--chat-leading": "1.75",
         "--chat-flow": "2em",
      });
   });

   it("preset vars per mode, theme fonts mapped to bundled families", () => {
      const light = resolveVars(a({ theme: "modern-minimal" }), false);
      expect(light["--background"]).toBe("#ffffff");
      expect(light["--font-sans"]).toBe('"Inter Variable", Inter, sans-serif');
      expect(light["--font-mono"]).toBe('"JetBrains Mono Variable", JetBrains Mono, monospace');
      const dark = resolveVars(a({ theme: "modern-minimal" }), true);
      expect(dark["--background"]).toBe("#171717");
      // dark omits fonts: falls back to light
      expect(dark["--font-sans"]).toBe('"Inter Variable", Inter, sans-serif');
   });

   it("explicit font overrides the theme font; spacing is skipped", () => {
      const v = resolveVars(a({ theme: "modern-minimal", font: "outfit" }), false);
      expect(v["--font-sans"]).toBe(
         '"Outfit Variable", ui-sans-serif, system-ui, -apple-system, sans-serif',
      );
      expect(Object.values(PRESETS).some((p) => "spacing" in p.light)).toBe(true);
      for (const id of Object.keys(PRESETS))
         expect(resolveVars(a({ theme: id }), false)).not.toHaveProperty("--spacing");
   });
});

describe("custom font vars", () => {
   it("uses the text with system fallback, maps bundled names; empty = theme default", () => {
      expect(
         resolveVars(a({ font: "custom", customFont: "Inter, Arial" }), false)["--font-sans"],
      ).toBe('"Inter Variable", Inter, Arial, ui-sans-serif, system-ui, -apple-system, sans-serif');
      expect(
         resolveVars(a({ mono: "custom", customMono: "Berkeley Mono" }), false)["--font-mono"],
      ).toBe("Berkeley Mono, ui-monospace, monospace");
      expect(resolveVars(a({ font: "custom", customFont: "  " }), false)).not.toHaveProperty(
         "--font-sans",
      );
      const mm = resolveVars(a({ theme: "modern-minimal", font: "custom" }), false);
      expect(mm["--font-sans"]).toBe('"Inter Variable", Inter, sans-serif');
   });
});

describe("rolledBack", () => {
   it("restores the previous value when the failed write is still the current one", () => {
      const prev = {};
      const tried = {};
      expect(rolledBack(tried, tried, prev)).toBe(prev);
   });
   it("keeps a newer value a later change already set", () => {
      const newer = {};
      expect(rolledBack(newer, {}, {})).toBe(newer);
   });
});

describe("stepIndex", () => {
   it("steps, clamps, jumps", () => {
      expect(stepIndex(0, "ArrowDown", 3)).toBe(1);
      expect(stepIndex(2, "ArrowDown", 3)).toBe(2);
      expect(stepIndex(0, "ArrowUp", 3)).toBe(0);
      expect(stepIndex(-1, "ArrowDown", 3)).toBe(0);
      expect(stepIndex(1, "Home", 3)).toBe(0);
      expect(stepIndex(0, "End", 3)).toBe(2);
      expect(stepIndex(0, "ArrowDown", 0)).toBe(-1);
   });
});

describe("mapFontStack", () => {
   it("inserts bundled families, keeps others", () => {
      expect(mapFontStack('"Geist Mono", ui-monospace, monospace')).toBe(
         '"Geist Mono Variable", "Geist Mono", ui-monospace, monospace',
      );
      expect(mapFontStack("dm sans, sans-serif")).toBe('"DM Sans Variable", dm sans, sans-serif');
      expect(mapFontStack("Poppins, sans-serif")).toBe("Poppins, sans-serif");
   });
});

describe("presets", () => {
   it("has all 42 tweakcn presets with core colors in both modes", () => {
      expect(Object.keys(PRESETS)).toHaveLength(42);
      expect(THEMES).toHaveLength(44);
      for (const p of Object.values(PRESETS)) {
         for (const isDark of [false, true]) {
            const v = modeVars(p, isDark);
            expect(v.background).toBeTruthy();
            expect(v.foreground).toBeTruthy();
         }
      }
   });

   it("Harness is the default theme, listed first", () => {
      expect(DEFAULT_APPEARANCE.theme).toBe("harness");
      expect(THEMES[0]).toEqual({ id: "harness", label: "Harness" });
      expect(normalize({ theme: "harness" }).theme).toBe("harness");
      expect(resolveVars(DEFAULT_APPEARANCE, true)["--background"]).toBeTruthy();
   });

   it("swatch and filter", () => {
      expect(swatch("default", true)).toHaveLength(4);
      expect(swatch("modern-minimal", false)).toEqual(["#3b82f6", "#f3f4f6", "#e0f2fe", "#ffffff"]);
      expect(filterThemes(THEMES, "  CYBER ").map((t) => t.id)).toEqual(["cyberpunk"]);
      expect(filterThemes(THEMES, "")).toHaveLength(44);
   });
});

describe("applyAppearance", () => {
   const fakeDoc = (systemDark: boolean) => {
      const classes = new Set<string>();
      const props = new Map<string, string>();
      return {
         classes,
         props,
         documentElement: {
            classList: {
               toggle: (c: string, f: boolean) => (f ? classes.add(c) : classes.delete(c)),
            },
            style: {
               setProperty: (k: string, v: string) => void props.set(k, v),
               removeProperty: (k: string) => props.delete(k),
            },
         },
         defaultView: { matchMedia: () => ({ matches: systemDark }) },
      };
   };

   it("sets dark class from mode / system and clears stale vars", () => {
      const d = fakeDoc(true);
      applyAppearance(a({ theme: "claude" }), d);
      expect(d.classes.has("dark")).toBe(true);
      expect(d.props.get("--background")).toBe(PRESETS.claude!.dark.background);
      applyAppearance(a({ theme: "default", mode: "light" }), d);
      expect(d.classes.has("dark")).toBe(false);
      expect([...d.props.keys()]).toEqual([
         "--app-font-size",
         "--chat-font-size",
         "--chat-leading",
         "--chat-flow",
         "--terminal-font-size",
         "--code-font-size",
      ]);
   });

   it("sets the islands class from the layout", () => {
      const d = fakeDoc(false);
      applyAppearance(a({ layout: "islands" }), d);
      expect(d.classes.has("islands")).toBe(true);
      applyAppearance(a({ layout: "flat" }), d);
      expect(d.classes.has("islands")).toBe(false);
   });
});
