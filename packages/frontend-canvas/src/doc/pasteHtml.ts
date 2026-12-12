import { MARKS, type Mark, normalizeRuns, plainOf } from "./runs";
import type { Run } from "./schema";

// Pasted HTML (into the canvas text editor, or onto the board) keeps bold, italic, underline and strikethrough
// and nothing else: no fonts, colors, links, images or block structure beyond lines.

const BLOCKS = new Set([
   "P",
   "DIV",
   "LI",
   "UL",
   "OL",
   "H1",
   "H2",
   "H3",
   "H4",
   "H5",
   "H6",
   "BLOCKQUOTE",
   "PRE",
   "TR",
   "TABLE",
   "SECTION",
   "ARTICLE",
   "HEADER",
   "FOOTER",
]);
const SKIP = new Set(["SCRIPT", "STYLE", "HEAD", "META", "TITLE", "IMG", "SVG", "VIDEO", "AUDIO"]);

type Marks = Partial<Record<Mark, boolean>>;

/** The marks an element sets: by its tag, then its inline style (which can also turn one off). */
function marksOf(el: HTMLElement, inherited: Marks): Marks {
   const m: Marks = { ...inherited };
   switch (el.tagName) {
      case "B":
      case "STRONG":
         m.bold = true;
         break;
      case "I":
      case "EM":
         m.italic = true;
         break;
      case "U":
      case "INS":
         m.underline = true;
         break;
      case "S":
      case "STRIKE":
      case "DEL":
         m.strike = true;
         break;
   }
   const st = el.style;
   const weight = st?.fontWeight;
   if (weight) m.bold = weight === "bold" || weight === "bolder" || Number(weight) >= 600;
   if (st?.fontStyle) m.italic = st.fontStyle === "italic" || st.fontStyle === "oblique";
   const deco = `${st?.textDecorationLine ?? ""} ${st?.textDecoration ?? ""}`;
   if (st?.textDecorationLine || st?.textDecoration) {
      if (/none/.test(deco) && !/underline|line-through/.test(deco)) {
         m.underline = false;
         m.strike = false;
      } else {
         if (/underline/.test(deco)) m.underline = true;
         if (/line-through/.test(deco)) m.strike = true;
      }
   }
   return m;
}

/** Whether an element's own style keeps its white space (`<pre>` does by default). */
const keepsSpace = (el: HTMLElement) =>
   el.tagName === "PRE" || /^(pre|pre-wrap|break-spaces)$/.test(el.style?.whiteSpace ?? "");

/**
 * Pasted HTML as lines of runs with the four marks. HTML collapses white space and layout spaces at a line's
 * ends are dropped, except where white space is kept (`<pre>`, `white-space: pre`). Table cells are
 * separated by a tab, rows are lines. Empty lines at the ends are dropped.
 */
export function pasteLines(html: string): Run[][] {
   const doc = new DOMParser().parseFromString(html, "text/html");
   const lines: Run[][] = [[]];
   // Segments of kept white space: not merged with others, not trimmed.
   const kept = new Set<Run>();
   const newLine = () => lines.push([]);
   const add = (raw: string, marks: Marks, pre: boolean) => {
      const text = (pre ? raw : raw.replace(/\s+/g, " ")).replace(/\u00a0/g, " ");
      if (!text) return;
      const line = lines[lines.length - 1]!;
      const seg: Run = { text };
      for (const k of MARKS) if (marks[k]) seg[k] = true;
      const last = line[line.length - 1];
      if (last && kept.has(last) === pre && MARKS.every((k) => last[k] === seg[k]))
         last.text += text;
      else {
         line.push(seg);
         if (pre) kept.add(seg);
      }
   };
   const walk = (node: Node, marks: Marks, pre: boolean) => {
      for (const child of Array.from(node.childNodes)) {
         if (child.nodeType === 3) {
            if (pre) {
               (child.textContent ?? "").split("\n").forEach((part, i) => {
                  if (i > 0) newLine();
                  add(part, marks, true);
               });
            } else add(child.textContent ?? "", marks, false);
            continue;
         }
         if (child.nodeType !== 1) continue;
         const el = child as HTMLElement;
         if (SKIP.has(el.tagName)) continue;
         if (el.tagName === "BR") {
            newLine();
            continue;
         }
         const block = BLOCKS.has(el.tagName);
         if (block && lines[lines.length - 1]!.length) newLine();
         if ((el.tagName === "TD" || el.tagName === "TH") && lines[lines.length - 1]!.length)
            add("\t", {}, true);
         walk(el, marksOf(el, marks), pre || keepsSpace(el));
         if (block && lines[lines.length - 1]!.length) newLine();
      }
   };
   walk(doc.body, {}, false);
   // Spaces around a line's ends are layout, not text.
   for (const line of lines) {
      const first = line[0];
      if (first && !kept.has(first)) first.text = first.text.replace(/^ +/, "");
      const last = line[line.length - 1];
      if (last && !kept.has(last)) last.text = last.text.replace(/ +$/, "");
   }
   const cleaned = lines.map((l) => l.filter((s) => s.text));
   while (cleaned.length && !cleaned[0]!.length) cleaned.shift();
   while (cleaned.length && !cleaned[cleaned.length - 1]!.length) cleaned.pop();
   return cleaned;
}

/** Pasted plain text as lines (no marks). */
export function plainLines(text: string): Run[][] {
   return text.split(/\r\n|\r|\n/).map((t) => (t ? [{ text: t }] : []));
}

/** Whether any run of `lines` carries a mark. */
export const hasMarks = (lines: readonly (readonly Run[])[]): boolean =>
   lines.some((l) => l.some((r) => MARKS.some((k) => r[k])));

/**
 * Pasted HTML onto the board as one text with runs covering all of it (lines joined by "\n"); null
 * when it has no text or no mark (then it is a plain paste).
 */
export function htmlRuns(html: string): { text: string; runs: Run[] } | null {
   const lines = pasteLines(html);
   if (!hasMarks(lines)) return null;
   const runs: Run[] = [];
   lines.forEach((line, i) => {
      if (i > 0) runs.push({ text: "\n" });
      for (const s of line) runs.push(s);
   });
   const normal = normalizeRuns(runs);
   return normal ? { text: plainOf(runs), runs: normal } : null;
}
