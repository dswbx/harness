import { facingOfBox } from "./brace";
import { FONT, LEADING, type StyleDefaults } from "./look";
import type { ArrowElement, ArrowEnd, CanvasElement, Facing, TaskElement } from "./schema";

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

/** Size of a new task card: the Graph view's detail card (cards made before keep their size). */
export const TASK_CARD_SIZE: [number, number] = [240, 64];

/**
 * Size limits of a task card, px. minH 48: title + meta line (the Graph view's condensed card, 42 px of
 * content). maxH 64: the excerpt is shown too (60 px of content), so a taller card shows nothing more.
 */
export const TASK_CARD_LIMITS = { minW: 160, maxW: 400, minH: 48, maxH: 64 };

/** `w`, `h` held to `TASK_CARD_LIMITS`. */
export const clampTaskSize = (w: number, h: number): [number, number] => {
   const L = TASK_CARD_LIMITS;
   return [Math.min(L.maxW, Math.max(L.minW, w)), Math.min(L.maxH, Math.max(L.minH, h))];
};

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
