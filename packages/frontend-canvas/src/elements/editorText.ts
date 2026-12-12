import { $getSelectionStyleValueForProperty, $patchStyleText } from "@lexical/selection";
import {
   $createParagraphNode,
   $createTextNode,
   $getRoot,
   $getSelection,
   $isElementNode,
   $isLineBreakNode,
   $isRangeSelection,
   $isTextNode,
   type EditorState,
   type LexicalEditor,
   type RangeSelection,
   type TextFormatType,
   type TextNode,
} from "lexical";
import type { TextFormat } from "../board/uiState";
import { FONT, type Size, sizeOfFont } from "../doc/look";
import { MARKS, type Mark, type MarkState } from "../doc/runs";
import type { Run } from "../doc/schema";

// The Lexical side of the rich text editor (ADR 0048): an element's plain text and runs to editor
// content and back. Paragraphs are lines; a text node's format bits are the marks and its
// `font-size` style the size. The pure part (no DOM) so it can be tested on a headless editor.

const FORMAT: Record<Mark, TextFormatType> = {
   bold: "bold",
   italic: "italic",
   underline: "underline",
   strike: "strikethrough",
};

/** Commands commit at once (a click or key is one step). */
const DISCRETE = { discrete: true } as const;

/** The bold bit of a text format (Lexical's `IS_BOLD`), for an empty line's typing format. */
const BOLD_BIT = 1;

/** The `font-size` style of a size preset. */
export const sizeStyle = (size: Size) => `font-size: ${FONT[size]}px;`;

/** The size preset a text node style says, when it is one. */
export function sizeOfStyle(style: string): Size | undefined {
   const m = /font-size:\s*([\d.]+)px/.exec(style);
   return m ? sizeOfFont(Number(m[1])) : undefined;
}

/** The text as lines of runs: each `\n` starts a new line; empty lines have no runs. */
export function linesOf(plain: string, runs: readonly Run[] | undefined): Run[][] {
   const lines: Run[][] = [[]];
   for (const r of runs?.length ? runs : [{ text: plain }]) {
      r.text.split("\n").forEach((part, i) => {
         if (i > 0) lines.push([]);
         if (part) lines[lines.length - 1]!.push({ ...r, text: part });
      });
   }
   return lines;
}

/**
 * Fills the editor with the text (call inside an update). `bold`: an element-wide bold weight, shown as
 * bold on every run (and for typing in an empty line).
 */
export function $fillRuns(plain: string, runs: readonly Run[] | undefined, bold = false): void {
   const root = $getRoot();
   root.clear();
   for (const line of linesOf(plain, runs)) {
      const p = $createParagraphNode();
      if (!line.length && bold) p.setTextFormat(BOLD_BIT);
      for (const r of line) {
         const node = $createTextNode(r.text);
         for (const m of MARKS) if (r[m] || (m === "bold" && bold)) node.toggleFormat(FORMAT[m]);
         if (r.size) node.setStyle(sizeStyle(r.size));
         p.append(node);
      }
      root.append(p);
   }
}

const marksOf = (r: Run | undefined): Omit<Run, "text"> => {
   const { text: _, ...marks } = r ?? { text: "" };
   return marks;
};

/**
 * The editor's text (call inside a read): the plain string and runs covering all of it, equal marks
 * merged, unmarked pieces included (`normalizeRuns` drops them). A line break between lines takes
 * the marks of the text before it, so a bold text stays one bold run.
 */
export function $readRuns(): { plain: string; runs: Run[] } {
   const out: Run[] = [];
   const push = (r: Run) => {
      const last = out[out.length - 1];
      const same = last && MARKS.every((m) => last[m] === r[m]) && last.size === r.size;
      if (same) last.text += r.text;
      else out.push(r);
   };
   $getRoot()
      .getChildren()
      .forEach((line, i) => {
         if (i > 0) push({ ...marksOf(out[out.length - 1]), text: "\n" });
         if (!$isElementNode(line)) return;
         for (const n of line.getChildren()) {
            if ($isLineBreakNode(n)) {
               push({ ...marksOf(out[out.length - 1]), text: "\n" });
            } else if ($isTextNode(n)) {
               const run: Run = { text: n.getTextContent() };
               for (const m of MARKS) if (n.hasFormat(FORMAT[m])) run[m] = true;
               const size = sizeOfStyle(n.getStyle());
               if (size) run.size = size;
               if (run.text) push(run);
            }
         }
      });
   return { plain: out.map((r) => r.text).join(""), runs: out };
}

/** The plain text and runs (covering all of it) of an editor state. */
export const editorStateToRuns = (state: EditorState) => state.read($readRuns);

// Selection: what the format bar shows and does

/** The text nodes the selection covers with at least one character. Empty for a caret. */
function $selectedTexts(sel: RangeSelection): TextNode[] {
   if (sel.isCollapsed()) return [];
   const [start, end] = sel.isBackward() ? [sel.focus, sel.anchor] : [sel.anchor, sel.focus];
   return sel.getNodes().filter((n): n is TextNode => {
      if (!$isTextNode(n)) return false;
      if (n.is(start.getNode()) && start.offset >= n.getTextContentSize()) return false;
      if (n.is(end.getNode()) && end.offset === 0) return false;
      return true;
   });
}

const state = (has: boolean[]): MarkState =>
   has.every(Boolean) ? "on" : has.some(Boolean) ? "mixed" : "off";

/**
 * What the selection has (inside a read): null for a caret, else the state of each mark and the size
 * (`base`: the element's own size, for text without one; none: unknown).
 */
export function $formatOf(base: Size | undefined): TextFormat | null {
   const sel = $getSelection();
   if (!$isRangeSelection(sel)) return null;
   const texts = $selectedTexts(sel);
   if (!texts.length) return null;
   const sizes = new Set(texts.map((t) => sizeOfStyle(t.getStyle()) ?? base ?? null));
   return {
      bold: state(texts.map((t) => t.hasFormat("bold"))),
      italic: state(texts.map((t) => t.hasFormat("italic"))),
      underline: state(texts.map((t) => t.hasFormat("underline"))),
      strike: state(texts.map((t) => t.hasFormat("strikethrough"))),
      size: sizes.size === 1 ? [...sizes][0]! : "mixed",
   };
}

/**
 * Sets or clears a mark on the selection (a caret: for what is typed next): when not all of it has it, all
 * gets it, else none does.
 */
export function toggleMark(editor: LexicalEditor, mark: Mark): void {
   editor.update(() => {
      const sel = $getSelection();
      if (!$isRangeSelection(sel)) return;
      const type = FORMAT[mark];
      const texts = $selectedTexts(sel);
      if (!texts.length) return void sel.formatText(type);
      // `formatText` flips by the first text and gives all the same result: twice when that is the wrong one.
      const allOn = texts.every((t) => t.hasFormat(type));
      const firstOn = texts[0]!.hasFormat(type);
      sel.formatText(type);
      if (!allOn && firstOn) sel.formatText(type);
   }, DISCRETE);
}

/** Sets the size of the selection (a caret: for what is typed next); the element's own size clears it. */
export function setSize(editor: LexicalEditor, size: Size, base: Size | undefined): void {
   editor.update(() => {
      const sel = $getSelection();
      if (!$isRangeSelection(sel)) return;
      $patchStyleText(sel, { "font-size": size === base ? null : `${FONT[size]}px` });
   }, DISCRETE);
}

const ORDER: Size[] = ["s", "m", "l", "xl"];

/** One preset up or down, from the first selected text (a caret: its style). */
export function stepSize(editor: LexicalEditor, dir: 1 | -1, base: Size | undefined): void {
   editor.update(() => {
      const sel = $getSelection();
      if (!$isRangeSelection(sel)) return;
      const first = $selectedTexts(sel)[0];
      const caret = sizeOfFont(
         parseFloat($getSelectionStyleValueForProperty(sel, "font-size", "")),
      );
      const now = (first ? sizeOfStyle(first.getStyle()) : caret) ?? base ?? "m";
      const next = ORDER[Math.min(ORDER.length - 1, Math.max(0, ORDER.indexOf(now) + dir))]!;
      $patchStyleText(sel, { "font-size": next === base ? null : `${FONT[next]}px` });
   }, DISCRETE);
}
