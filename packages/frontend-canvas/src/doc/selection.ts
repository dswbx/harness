import { type AttachmentInput, baseName } from "@harness/api";
import { diffLabel } from "./diff";
import { isFrame, subcanvasDoc } from "./frames";
import { linkName } from "./link";
import {
   type ArrowEnd,
   boxOf,
   type CanvasDoc,
   type CanvasElement,
   type FrameElement,
   isArrow,
   isBound,
} from "./schema";

// The board's selection as context for the Main Thread: a chip in the prompt box, and a Markdown file
// sent with each message while the chip shows.

/** A part of the board, in canvas px. */
export type Area = { x: number; y: number; w: number; h: number };

/** Characters of a name in the chip. */
const NAME_MAX = 28;
/** Names the chip lists before "+N". */
const CHIP_NAMES = 2;
/** Characters of an element's text in the file. */
const TEXT_MAX = 2000;

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const r = (v: number) => Math.round(v);

/** The element's own text: a label, a text's content, a note's or file's name, a pin's title. */
export function elementText(el: CanvasElement): string {
   switch (el.type) {
      case "rect":
      case "ellipse":
      case "brace":
      case "arrow":
         return el.label;
      case "icon":
         return el.label || el.name;
      case "text":
         return el.text;
      case "note":
      case "html":
      case "image":
         return baseName(el.path);
      case "file":
         return el.name || baseName(el.path);
      case "pin":
         return el.title;
      case "comment":
         return el.messages[0]?.text ?? "";
      case "terminal":
         return `Terminal ${el.terminalId}`;
      case "diff":
         return diffLabel(el);
      case "link":
         return linkName(el);
      default:
         // An element of an unknown type (a newer build wrote it).
         return "";
   }
}

/** A short name for the chip: the element's text on one line, else its type. */
export const elementName = (el: CanvasElement) =>
   cut(oneLine(elementText(el)) || el.type, NAME_MAX);

/** The selected elements that are still on the board, in selection order. */
export function selectedElements(doc: CanvasDoc, ids: readonly string[]): CanvasElement[] {
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   return ids.flatMap((id) => byId.get(id) ?? []);
}

/** The chip's text, e.g. "2 selected: Session token?, Notes.md"; null when nothing is selected. */
export function selectionLabel(els: readonly CanvasElement[]): string | null {
   if (!els.length) return null;
   const names = els.slice(0, CHIP_NAMES).map(elementName);
   const more = els.length - names.length;
   return `${els.length} selected: ${names.join(", ")}${more > 0 ? `, +${more}` : ""}`;
}

export const areaText = (a: Area) => `x ${r(a.x)}, y ${r(a.y)}, w ${r(a.w)}, h ${r(a.h)}`;
const quoted = (s: string) => JSON.stringify(cut(s, TEXT_MAX));

function refText(doc: CanvasDoc, id: string): string {
   const el = doc.elements.find((e) => e.id === id);
   return el
      ? `\`${id}\` (${el.type}${elementText(el) ? ` ${quoted(oneLine(elementText(el)))}` : ""})`
      : `\`${id}\``;
}

function endText(doc: CanvasDoc, end: ArrowEnd): string {
   return isBound(end) ? refText(doc, end.element) : `point x ${r(end.x)}, y ${r(end.y)}`;
}

/** The lines that describe one element; `tag` says why it is listed, e.g. "pinned". */
export function elementLines(doc: CanvasDoc, el: CanvasElement, tag?: string): string[] {
   const lines = [`## \`${el.id}\` ${el.type}${tag ? ` (${tag})` : ""}`, ""];
   const text = elementText(el);
   if (el.type === "icon") lines.push(`- Icon: \`${el.name}\``, `- Label: ${quoted(el.label)}`);
   else if (
      el.type === "text" ||
      el.type === "rect" ||
      el.type === "ellipse" ||
      el.type === "brace" ||
      el.type === "arrow"
   )
      lines.push(`- ${el.type === "text" ? "Text" : "Label"}: ${quoted(text)}`);
   else if (text) lines.push(`- Name: ${quoted(text)}`);
   if ((el.type === "rect" || el.type === "ellipse") && el.icon)
      lines.push(
         `- Icon: \`${el.icon}\` (${el.iconAt ?? "top-left"}, ${el.iconPlace ?? "inside"})`,
      );
   if (el.type === "note" || el.type === "html" || el.type === "image" || el.type === "file")
      lines.push(`- Path: \`${el.path}\``);
   if (el.type === "link") lines.push(`- URL: ${el.url}`);
   lines.push(`- Bounds: ${areaText(boxOf(el))}`);
   if (isArrow(el)) {
      lines.push(`- From: ${endText(doc, el.from)}`, `- To: ${endText(doc, el.to)}`);
   } else {
      const arrows = doc.elements.filter(
         (a) =>
            isArrow(a) &&
            ((isBound(a.from) && a.from.element === el.id) ||
               (isBound(a.to) && a.to.element === el.id)),
      );
      for (const a of arrows) {
         if (!isArrow(a)) continue;
         const out = isBound(a.from) && a.from.element === el.id;
         const other = out ? a.to : a.from;
         const label = a.label ? ` label ${quoted(oneLine(a.label))}` : "";
         lines.push(`- Arrow \`${a.id}\`${label} ${out ? "to" : "from"} ${endText(doc, other)}`);
      }
   }
   lines.push("");
   return lines;
}

/** Collapsed frame `id`: a subcanvas. Null when `id` is no subcanvas (or null). */
export function openSubcanvas(doc: CanvasDoc, id: string | null): FrameElement | null {
   const f = id ? doc.elements.find((e) => e.id === id) : undefined;
   return f && isFrame(f) && f.collapsed ? f : null;
}

/** Shifts board px into subcanvas `f`'s local px (its top left is 0, 0). */
const local = (a: Area, f: FrameElement): Area => ({ ...a, x: a.x - f.x, y: a.y - f.y });

/** What the Agent needs to know about the open subcanvas: what it is, its space, and `in`. */
const subcanvasText = (f: FrameElement) =>
   `Subcanvas \`${f.id}\` ${quoted(f.name || "Frame")} is open: a collapsed frame shown in its own window over the board. The user sees only its elements, not the board. Positions and sizes are local to it (its top left is 0, 0): pass "in": "${f.id}" to canvas_get, canvas_view and canvas_edit.`;

/**
 * The selection as a Markdown file for the Agent: each element (id, type, text or label, bounds,
 * the arrows connected to it) and the part of the board on screen (`visible`). Positions are canvas
 * px; with subcanvas `sub` open, local to it (as `in` reads them).
 */
export function selectionMarkdown(
   doc: CanvasDoc,
   els: readonly CanvasElement[],
   visible: Area,
   sub: FrameElement | null = null,
): string {
   const count = els.length === 1 ? "1 element" : `${els.length} elements`;
   let space = doc;
   let shown = els;
   if (sub) {
      space = subcanvasDoc(doc, sub.id);
      const byId = new Map(space.elements.map((e) => [e.id, e]));
      shown = els.map((e) => byId.get(e.id) ?? e);
   }
   const lines = [
      "# Canvas selection",
      "",
      sub
         ? `The user has ${count} selected in the open subcanvas. ${subcanvasText(sub)}`
         : `The user has ${count} selected on the board. Positions and sizes are canvas px.`,
      "",
      `Visible area: ${areaText(sub ? local(visible, sub) : visible)}`,
      "",
      ...shown.flatMap((el) => elementLines(space, el)),
   ];
   return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * The open subcanvas as a Markdown file for the Agent, when nothing is selected: what it is, how many
 * elements it holds, and the part of it on screen (`visible`, board px; written local).
 */
export function subcanvasMarkdown(doc: CanvasDoc, sub: FrameElement, visible: Area): string {
   const n = subcanvasDoc(doc, sub.id).elements.length;
   const lines = [
      "# Open subcanvas",
      "",
      subcanvasText(sub),
      "",
      `Elements: ${n}`,
      `Visible area: ${areaText(local(visible, sub))}`,
   ];
   return `${lines.join("\n")}\n`;
}

/** Base64 of a string's UTF-8 bytes. */
export function base64(text: string): string {
   let bin = "";
   for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
   return btoa(bin);
}

/** The selection file, as a pasted Markdown attachment. */
export function selectionAttachment(
   doc: CanvasDoc,
   els: readonly CanvasElement[],
   visible: Area,
   sub: FrameElement | null = null,
): AttachmentInput {
   return {
      type: "data",
      name: "canvas-selection.md",
      mime: "text/markdown",
      data: base64(selectionMarkdown(doc, els, visible, sub)),
   };
}

/** The open subcanvas file, as a pasted Markdown attachment. */
export function subcanvasAttachment(
   doc: CanvasDoc,
   sub: FrameElement,
   visible: Area,
): AttachmentInput {
   return {
      type: "data",
      name: "canvas-subcanvas.md",
      mime: "text/markdown",
      data: base64(subcanvasMarkdown(doc, sub, visible)),
   };
}
