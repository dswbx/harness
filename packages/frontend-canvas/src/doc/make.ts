import { facingOfBox } from "./brace";
import { FONT, LEADING, type StyleDefaults } from "./look";
import type {
   ArrowElement,
   ArrowEnd,
   CanvasElement,
   DiffElement,
   DiffScopeKind,
   Facing,
   TaskElement,
} from "./schema";

/** Types the user can draw from the toolbar. */
export type ShapeType = "rect" | "ellipse" | "text";

/** Size of a shape made by a click (no drag). */
export const DEFAULT_SIZE: Record<"rect" | "ellipse", [number, number]> = {
   rect: [160, 110],
   ellipse: [160, 110],
};

/** Padding of a text element, around its text (`TextNode`). */
export const TEXT_PAD = { x: 4, y: 2 };

let counter = 0;
/** A short id, unique in practice: type, time, a counter and a random part. */
export function newId(type: string): string {
   const rand = Math.floor(Math.random() * 36 ** 3).toString(36);
   return `${type}_${Date.now().toString(36)}${(counter++).toString(36)}${rand}`;
}

const base = (type: string, x: number, y: number, w: number, h: number) => ({
   id: newId(type),
   x,
   y,
   w,
   h,
   createdAt: Date.now(),
   createdBy: "user",
});

/**
 * A new shape at a box. A text with `w` 0 has auto width: it grows with its text and does not
 * wrap; a resize gives it a fixed width.
 */
export function makeShape(
   type: ShapeType,
   box: { x: number; y: number; w: number; h: number },
   st: StyleDefaults,
): CanvasElement {
   if (type === "text") {
      const fontSize = FONT[st.size];
      return {
         ...base("text", box.x, box.y, box.w, Math.round(fontSize * LEADING + TEXT_PAD.y * 2)),
         type: "text",
         style: { color: st.color },
         text: "",
         fontSize,
         weight: st.weight,
         align: st.align,
      };
   }
   return {
      ...base(type, box.x, box.y, box.w, box.h),
      type,
      style: { color: st.color, fill: st.fill, strokeWidth: st.strokeWidth, size: st.size },
      label: "",
   };
}

export function makeArrow(from: ArrowEnd, to: ArrowEnd, st: StyleDefaults): ArrowElement {
   return {
      ...base("arrow", 0, 0, 0, 0),
      type: "arrow",
      style: { color: st.color, strokeWidth: st.strokeWidth },
      from,
      to,
      bend: 0,
      heads: st.heads,
      label: "",
   };
}

/** Size of a new note, html element and terminal. */
export const NOTE_SIZE: [number, number] = [320, 220];
export const HTML_SIZE: [number, number] = [400, 300];
export const TERMINAL_SIZE: [number, number] = [560, 340];

/** A new note centered on `at`, showing the Markdown file at `path` (relative to `panels/`). */
export function makeNote(
   path: string,
   at: { x: number; y: number },
   createdBy = "user",
): CanvasElement {
   const [w, h] = NOTE_SIZE;
   return {
      ...base("note", Math.round(at.x - w / 2), Math.round(at.y - h / 2), w, h),
      createdBy,
      type: "note",
      style: {},
      path,
   };
}

/** A new terminal centered on `at`, showing the Session's Terminal tab `terminalId`. */
export function makeTerminal(terminalId: number, at: { x: number; y: number }): CanvasElement {
   const [w, h] = TERMINAL_SIZE;
   return {
      ...base("terminal", Math.round(at.x - w / 2), Math.round(at.y - h / 2), w, h),
      type: "terminal",
      style: {},
      terminalId,
   };
}

/** Size of a new diff element, and the least a drag makes one. */
export const DIFF_SIZE: [number, number] = [560, 480];

/** A new diff element centered on `at`, showing `scope` (`sha`: the commit of a `commit` scope). */
export function makeDiff(
   at: { x: number; y: number },
   scope: DiffScopeKind = "uncommitted",
   commit?: { sha: string; title?: string },
   createdBy = "user",
): DiffElement {
   const [w, h] = DIFF_SIZE;
   return {
      ...base("diff", Math.round(at.x - w / 2), Math.round(at.y - h / 2), w, h),
      createdBy,
      type: "diff",
      style: {},
      scope,
      ...(scope === "commit" && commit ? { sha: commit.sha, title: commit.title } : {}),
   };
}

/** The least size of a note, terminal, diff and icon placed by a drag (smaller drags grow to it). */
export const PLACE_MIN: Record<"note" | "terminal" | "diff" | "icon", [number, number]> = {
   note: [160, 100],
   terminal: [320, 200],
   diff: [280, 44],
   icon: [16, 16],
};

/**
 * Where a placed element goes: centered on `at` at `size` for a click, the dragged `box` (at least
 * `min`) for a drag. Canvas px, rounded.
 */
export function placedBox(
   at: { x: number; y: number },
   size: readonly [number, number],
   min: readonly [number, number],
   box?: { x: number; y: number; w: number; h: number },
): { x: number; y: number; w: number; h: number } {
   if (box)
      return {
         x: Math.round(box.x),
         y: Math.round(box.y),
         w: Math.round(Math.max(box.w, min[0])),
         h: Math.round(Math.max(box.h, min[1])),
      };
   const [w, h] = size;
   return { x: Math.round(at.x - w / 2), y: Math.round(at.y - h / 2), w, h };
}

/** Size of a new task card: the Graph view's detail card (cards made before keep their size). */
export const TASK_CARD_SIZE: [number, number] = [240, 64];

/** A new card for the task `taskId` with its top left at `x`, `y`. */
export function makeTaskCard(taskId: string, x: number, y: number): TaskElement {
   const [w, h] = TASK_CARD_SIZE;
   return { ...base("task", Math.round(x), Math.round(y), w, h), type: "task", style: {}, taskId };
}

/** Size of a brace or icon made by a click (no drag). A brace is tall: tip right. */
export const BRACE_SIZE: [number, number] = [28, 140];
export const ICON_SIZE = 48;
/** The thin side of a brace drawn with Shift (a pure vertical or horizontal span), px. */
export const BRACE_THIN = 20;

/** The style of a brace or icon from the style defaults. */
const lineStyle = (st: StyleDefaults) => ({
   color: st.color,
   strokeWidth: st.strokeWidth,
   size: st.size,
});

/**
 * A new brace in `box`. `facing`: where the tip points; by default from the box (taller than wide:
 * right, else down). `style`: the element's style, by default from the style defaults.
 */
export function makeBrace(
   box: { x: number; y: number; w: number; h: number },
   st: StyleDefaults,
   opts: { facing?: Facing; label?: string; style?: CanvasElement["style"] } = {},
): CanvasElement {
   return {
      ...base("brace", box.x, box.y, box.w, box.h),
      type: "brace",
      style: opts.style ?? lineStyle(st),
      facing: opts.facing ?? facingOfBox(box.w, box.h),
      label: opts.label ?? "",
   };
}

/** A new icon (Lucide `name`) in a square box of side `size` at `x`, `y`. */
export function makeIcon(
   name: string,
   at: { x: number; y: number; size: number },
   st: StyleDefaults,
   opts: { label?: string; style?: CanvasElement["style"] } = {},
): CanvasElement {
   return {
      ...base("icon", at.x, at.y, at.size, at.size),
      type: "icon",
      style: opts.style ?? lineStyle(st),
      name,
      label: opts.label ?? "",
   };
}
