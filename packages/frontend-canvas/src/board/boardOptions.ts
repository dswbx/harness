import { type Stored, storedValue, useStoredValue } from "@harness/api";
import { metaDown } from "./metaKey";

// Board options: one set for all boards (app scope), set in the menu at the board's top left.

export type BoardBackground = "blank" | "dots" | "grid" | "gridPlus";
export type ZoomedOut = "card" | "dot" | "hide";
export type Wheel = "pan" | "zoom";
export type OnOpen = "restore" | "fit";

export const GRID_SIZES = [8, 16, 32] as const;
export type GridSize = (typeof GRID_SIZES)[number];

export type BoardOptions = {
   background: BoardBackground;
   gridSize: GridSize;
   /** Moved, resized and placed elements land on the grid (⌘ held: off). */
   snap: boolean;
   /** Resolved side chats show their pins (faded). */
   showResolved: boolean;
   /** What a side chat pin shows when the board is zoomed far out. */
   zoomedOut: ZoomedOut;
   minimap: boolean;
   /** Dependency Lines between task cards. */
   taskLinks: boolean;
   /** Elements an Agent just changed are outlined for a moment. */
   highlightEdits: boolean;
   wheel: Wheel;
   onOpen: OnOpen;
};

export const DEFAULT_BOARD_OPTIONS: BoardOptions = {
   background: "blank",
   gridSize: 16,
   snap: false,
   showResolved: false,
   zoomedOut: "dot",
   minimap: false,
   taskLinks: true,
   highlightEdits: true,
   wheel: "pan",
   onOpen: "restore",
};

const oneOf =
   <T extends string | number>(...vs: readonly T[]) =>
   (v: unknown): v is T =>
      vs.includes(v as T);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

const FIELDS: { [K in keyof BoardOptions]: (v: unknown) => v is BoardOptions[K] } = {
   background: oneOf("blank", "dots", "grid", "gridPlus"),
   gridSize: oneOf(...GRID_SIZES),
   snap: isBool,
   showResolved: isBool,
   zoomedOut: oneOf("card", "dot", "hide"),
   minimap: isBool,
   taskLinks: isBool,
   highlightEdits: isBool,
   wheel: oneOf("pan", "zoom"),
   onOpen: oneOf("restore", "fit"),
};

/**
 * The stored text to options: each valid field over the defaults. Unknown fields (a newer build's),
 * bad values and bad data are ignored, so an older or newer object still loads.
 */
export function parseBoardOptions(raw: string | null): BoardOptions {
   const out: BoardOptions = { ...DEFAULT_BOARD_OPTIONS };
   if (raw === null) return out;
   let v: unknown;
   try {
      v = JSON.parse(raw);
   } catch {
      return out;
   }
   if (typeof v !== "object" || v === null || Array.isArray(v)) return out;
   const src = v as Record<string, unknown>;
   for (const k of Object.keys(FIELDS) as (keyof BoardOptions)[])
      if (FIELDS[k](src[k])) (out as Record<string, unknown>)[k] = src[k];
   return out;
}

export const boardOptionsStore: Stored<BoardOptions> = storedValue<BoardOptions>({
   key: "harness.canvas.options",
   scope: "app",
   parse: parseBoardOptions,
});

export const useBoardOptions = (): BoardOptions => useStoredValue(boardOptionsStore);

/** Changes some options (the rest stay). */
export const setBoardOptions = (patch: Partial<BoardOptions>) =>
   void boardOptionsStore.set({ ...boardOptionsStore.get(), ...patch });

export const resetBoardOptions = () => void boardOptionsStore.set({ ...DEFAULT_BOARD_OPTIONS });

/** The grid size elements snap to now, or null: snap is off, or ⌘ is held. */
export function activeSnap(): number | null {
   const o = boardOptionsStore.get();
   return o.snap && !metaDown() ? o.gridSize : null;
}
