import { $isCodeNode, CodeHighlightNode, CodeNode } from "@lexical/code";
import { LinkNode } from "@lexical/link";
import { $isListItemNode, $isListNode, ListItemNode, ListNode } from "@lexical/list";
import {
   $convertFromMarkdownString,
   $convertToMarkdownString,
   BOLD_ITALIC_STAR,
   BOLD_ITALIC_UNDERSCORE,
   BOLD_STAR,
   BOLD_UNDERSCORE,
   CODE,
   HEADING,
   INLINE_CODE,
   ITALIC_STAR,
   ITALIC_UNDERSCORE,
   LINK,
   ORDERED_LIST,
   QUOTE,
   STRIKETHROUGH,
   type Transformer,
   UNORDERED_LIST,
} from "@lexical/markdown";
import { $isQuoteNode, HeadingNode, QuoteNode } from "@lexical/rich-text";
import {
   $createParagraphNode,
   $getRoot,
   $getSelection,
   $isLineBreakNode,
   $isParagraphNode,
   $isRangeSelection,
   $isTabNode,
   $isTextNode,
   type ElementNode,
   type LexicalEditor,
   type LexicalNode,
   type PointType,
   type SerializedEditorState,
} from "lexical";
import { IssueRefNode } from "../issueRefs/IssueRefNode";
import { ISSUE_URL_REF } from "../issueRefs/promptIssueRefs";
import { LinkChipNode } from "../links/LinkChipNode";
import { LINK_CHIP } from "../links/promptLinks";
import { PrRefNode } from "../prRefs/PrRefNode";
import { PR_REF, PR_URL_REF } from "../prRefs/promptPrRefs";

export const PROMPT_NODES = [
   ListNode,
   ListItemNode,
   CodeNode,
   CodeHighlightNode,
   LinkNode,
   QuoteNode,
   HeadingNode,
   PrRefNode,
   IssueRefNode,
   LinkChipNode,
];

export const PROMPT_TRANSFORMERS: Transformer[] = [
   QUOTE,
   UNORDERED_LIST,
   ORDERED_LIST,
   CODE,
   INLINE_CODE,
   BOLD_ITALIC_STAR,
   BOLD_ITALIC_UNDERSCORE,
   BOLD_STAR,
   BOLD_UNDERSCORE,
   ITALIC_STAR,
   ITALIC_UNDERSCORE,
   STRIKETHROUGH,
   LINK,
   PR_REF,
   // Before `LINK_CHIP`: a PR URL is a PR chip.
   PR_URL_REF,
   // Before `LINK_CHIP`: a Linear issue URL is an issue chip.
   ISSUE_URL_REF,
   LINK_CHIP,
];

/** A document's (`MarkdownEditor`): the prompt's, plus headings. A prompt keeps `# ` as text. */
export const DOCUMENT_TRANSFORMERS: Transformer[] = [HEADING, ...PROMPT_TRANSFORMERS];

/** The inline ones (bold, code, links, PR and issue refs, link chips): what a one-line editor (`singleLine`) turns typed Markdown into. */
export const INLINE_TRANSFORMERS: Transformer[] = PROMPT_TRANSFORMERS.filter(
   (t) => t.type === "text-format" || t.type === "text-match",
);

/** Markdown of one top-level block. `$convertToMarkdownString(…, node)` exports `node.getChildren()` as top-level blocks, so hand it a one-child stand-in. */
const $blockMarkdown = (n: LexicalNode, transformers: Transformer[]) =>
   $convertToMarkdownString(
      transformers,
      { getChildren: () => [n] } as unknown as ElementNode,
      false,
   );

/**
 * Markdown of the editor's content, escapes undone outside code (call inside read/update). Each line the user typed is
 * its own paragraph: paragraphs join with "\n", an empty paragraph is a blank line. Lists and code blocks get a blank
 * line around them, so a paragraph after a list is not read as part of the last item.
 */
export function $exportMarkdown(transformers = PROMPT_TRANSFORMERS): string {
   const lines: string[] = [];
   let prev: "text" | "block" | "empty" | null = null;
   for (const n of $getRoot().getChildren()) {
      const md = $blockMarkdown(n, transformers);
      const kind = !$isParagraphNode(n) ? "block" : md.trim() ? "text" : "empty";
      if (kind === "empty") {
         if (prev) lines.push("");
      } else {
         if (prev && prev !== "empty" && (prev === "block" || kind === "block")) lines.push("");
         lines.push(md);
      }
      if (prev || kind !== "empty") prev = kind;
   }
   while (lines.at(-1) === "") lines.pop();
   return unescapeMarkdown(lines.join("\n"));
}

const $isEmptyParagraph = (n: LexicalNode | null) =>
   $isParagraphNode(n) && n.getTextContentSize() === 0;

/**
 * Replace the editor's content with Markdown (call inside update), read the way `$exportMarkdown` writes it: each line
 * its own paragraph, a blank line an empty paragraph. The one blank line export puts between a list, code block or
 * quote and a line of text is not kept as an empty paragraph: export writes it back. Moves the selection to the start
 * when there is one.
 */
export function $importMarkdown(md: string, transformers = PROMPT_TRANSFORMERS) {
   $convertFromMarkdownString(md.replace(/\r\n?/g, "\n"), transformers, undefined, true);
   for (const n of $getRoot().getChildren()) {
      const [prev, next] = [n.getPreviousSibling(), n.getNextSibling()];
      if (!$isEmptyParagraph(n) || !prev || !next) continue;
      if ($isEmptyParagraph(prev) || $isEmptyParagraph(next)) continue;
      // Between two blocks it stays: two lists side by side would merge into one.
      if ($isParagraphNode(prev) !== $isParagraphNode(next)) n.remove();
   }
}

/** Paste plain text: each line becomes its own block (paragraph / list item); in a code block lines stay line breaks. */
export function $insertPlainText(text: string) {
   const sel = $getSelection();
   if (!$isRangeSelection(sel)) return;
   text = text.replace(/\r\n?/g, "\n");
   if ($inCode(sel.anchor.getNode())) return void sel.insertRawText(text);
   for (const [i, line] of text.split("\n").entries()) {
      const s = $getSelection();
      if (!$isRangeSelection(s)) return;
      if (i) s.insertParagraph();
      if (line) $getSelection()?.insertText(line);
   }
}

const $inCode = (n: LexicalNode) => [n, ...n.getParents()].some($isCodeNode);

/** Caret offset of `pt` within the text of `block` (whose children are leaves, as in a code block), or null. */
export function $offsetIn(block: ElementNode, pt: PointType): number | null {
   const node = pt.getNode();
   if (node.is(block))
      return block
         .getChildren()
         .slice(0, pt.offset)
         .reduce((a, c) => a + c.getTextContentSize(), 0);
   if (!node.getParent()?.is(block)) return null;
   let off = pt.type === "text" ? pt.offset : 0;
   for (let p = node.getPreviousSibling(); p; p = p.getPreviousSibling())
      off += p.getTextContentSize();
   return off;
}

/** Blocks whose children are leaves (text, line breaks): the caret's offset in them is a text offset. */
const $isFlat = (n: LexicalNode) => $isCodeNode(n) || $isQuoteNode(n);

/** Collapsed caret's top-level block and the caret's text offset in it (flat blocks only: code, quote; else offset null). */
function $caret() {
   const sel = $getSelection();
   if (!$isRangeSelection(sel) || !sel.isCollapsed()) return null;
   const top = sel.anchor.getNode().getTopLevelElement();
   if (!top) return null;
   return { sel, top, off: $isFlat(top) ? $offsetIn(top, sel.anchor) : null };
}

export type EscapeKey = "up" | "down" | "left" | "right";

/**
 * Leave a code block, quote (or list) that is the first/last block: ArrowDown on its last line / ArrowRight at its end adds an
 * empty paragraph after it; ArrowUp on the first line / ArrowLeft at the start adds one before it. Caret moves there.
 * Lists only escape with the caret at the very end of the last item (down/right) or start of the first (up/left).
 * Returns whether it did.
 */
export function $escapeBlock(key: EscapeKey): boolean {
   const c = $caret();
   if (!c) return false;
   const { sel, top, off } = c;
   const after = key === "down" || key === "right";
   if (after ? top.getNextSibling() : top.getPreviousSibling()) return false;
   if ($isFlat(top)) {
      if (off === null) return false;
      const text = top.getTextContent();
      const ok = {
         up: !text.slice(0, off).includes("\n"),
         down: !text.slice(off).includes("\n"),
         left: off === 0,
         right: off === text.length,
      }[key];
      if (!ok) return false;
   } else if ($isListNode(top)) {
      // Leaf at the list's edge: first/last text (nested items included), or an empty item itself.
      const edge = after ? top.getLastDescendant() : top.getFirstDescendant();
      const a = sel.anchor;
      const atEdge = $isTextNode(edge)
         ? a.type === "text" &&
           a.key === edge.getKey() &&
           a.offset === (after ? edge.getTextContentSize() : 0)
         : $isListItemNode(edge) && a.type === "element" && a.key === edge.getKey();
      if (!atEdge) return false;
   } else return false;
   const para = $createParagraphNode();
   if (after) top.insertAfter(para);
   else top.insertBefore(para);
   para.select();
   return true;
}

/**
 * Enter/Shift+Enter at the end of a code block whose last two lines are empty (Enter pressed 3 times): drop those empty
 * lines and move to a new paragraph after the block (an emptied block becomes that paragraph). Returns whether it did.
 */
export function $exitCode(): boolean {
   const c = $caret();
   if (!c || !$isCodeNode(c.top) || c.off === null) return false;
   const { top: code, off } = c;
   const text = code.getTextContent();
   if (off !== text.length || !(text.endsWith("\n\n") || text === "\n")) return false;
   for (let i = 0; i < 2 && $isLineBreakNode(code.getLastChild()); i++)
      code.getLastChild()!.remove();
   const para = $createParagraphNode();
   if (code.getTextContentSize() === 0) code.replace(para);
   else code.insertAfter(para);
   para.select();
   return true;
}

/**
 * Shift+Enter in a quote: a new line in it; on an empty last line, leave it (drop that line, new paragraph after;
 * an empty quote becomes that paragraph).
 */
export function $quoteBreak() {
   const c = $caret();
   if (!c || !$isQuoteNode(c.top) || c.off === null) return;
   const { sel, top: quote, off } = c;
   const text = quote.getTextContent();
   if (off !== text.length || !(text === "" || text.endsWith("\n")))
      return void sel.insertLineBreak();
   if ($isLineBreakNode(quote.getLastChild())) quote.getLastChild()!.remove();
   const para = $createParagraphNode();
   if (quote.getTextContentSize() === 0) quote.replace(para);
   else quote.insertAfter(para);
   para.select();
}

export const MAX_LIST_DEPTH = 5;

/** Indent (+1) / outdent (-1) the list items in the selection (nesting, max MAX_LIST_DEPTH levels). Other blocks never indent. */
export function $indentListItems(delta: 1 | -1) {
   const sel = $getSelection();
   if (!$isRangeSelection(sel)) return;
   const items = new Map<string, ListItemNode>();
   for (const n of sel.getNodes()) {
      const li = [n, ...n.getParents()].find(
         (x): x is ListItemNode => $isListItemNode(x) && !$isListNode(x.getFirstChild()),
      );
      if (li) items.set(li.getKey(), li);
   }
   for (const li of items.values()) {
      const next = li.getIndent() + delta;
      if (next >= 0 && next < MAX_LIST_DEPTH) li.setIndent(next);
   }
}

/** Tab in a code block: insert a tab. Shift+Tab: drop a leading tab (or up to 2 spaces) from the caret's line. */
export function $codeTab(shift: boolean) {
   const sel = $getSelection();
   if (!$isRangeSelection(sel)) return;
   if (!shift) return void sel.insertRawText("\t");
   const a = sel.anchor;
   let node: LexicalNode | null = a.getNode();
   let off = a.offset;
   if (a.type === "element") {
      const prev = a.offset > 0 ? a.getNode().getChildAtIndex(a.offset - 1) : null;
      [node, off] =
         prev && !$isLineBreakNode(prev)
            ? [prev, prev.getTextContentSize()]
            : [a.getNode().getChildAtIndex(a.offset), 0];
   }
   // Walk back to the line start; code text may hold "\n" itself or be split by LineBreakNodes.
   while (node) {
      const i = node.getTextContent().lastIndexOf("\n", off - 1);
      if (i >= 0 && off > 0) {
         off = i + 1;
         break;
      }
      const prev: LexicalNode | null = node.getPreviousSibling();
      if (!prev || $isLineBreakNode(prev)) {
         off = 0;
         break;
      }
      [node, off] = [prev, prev.getTextContentSize()];
   }
   if (node && off >= node.getTextContentSize()) [node, off] = [node.getNextSibling(), 0];
   if (!node || $isLineBreakNode(node)) return;
   if ($isTabNode(node)) return void node.remove();
   if (!$isTextNode(node)) return;
   const k =
      node.getTextContent()[off] === "\t"
         ? 1
         : Math.min(2, /^ */.exec(node.getTextContent().slice(off))![0].length);
   if (!k) return;
   const key = node.getKey();
   const fix = [a, sel.focus]
      .filter((pt) => pt.type === "text" && pt.key === key && pt.offset > off)
      .map((pt) => [pt, pt.offset] as const);
   node.spliceText(off, k, "");
   for (const [pt, o] of fix) pt.set(key, o - Math.min(k, o - off), "text");
}

/** Exact editor content, to put back after a failed send (no Markdown re-parse, so literal `2*3*4` stays literal). */
export type PromptSnapshot = SerializedEditorState;

/** The type of the node a running Voice Recording shows its live text in (`VoiceLiveNode`). */
export const VOICE_LIVE = "voice-live";

type SerializedNode = { type: string; children?: SerializedNode[] };
/** `n` without the live text of a recording: it is never stored, only its text after the stop. */
function withoutVoiceLive<T extends SerializedNode>(n: T): T {
   if (!n.children) return n;
   const children = n.children.filter((c) => c.type !== VOICE_LIVE).map(withoutVoiceLive);
   return { ...n, children };
}
export const snapshot = (editor: LexicalEditor): PromptSnapshot => {
   const s = editor.getEditorState().toJSON();
   return { ...s, root: withoutVoiceLive(s.root) };
};
/** Put `s` back only if the editor is empty. Returns whether it did. */
export function restoreSnapshot(editor: LexicalEditor, s: PromptSnapshot): boolean {
   if (editor.getEditorState().read(() => $getRoot().getTextContent().trim())) return false;
   editor.setEditorState(editor.parseEditorState(s));
   return true;
}

export type EnterCtx = {
   menuOpen: boolean;
   composing: boolean;
   shift: boolean;
   mod: boolean;
   block: "list" | "code" | "fence" | "quote" | "text";
   /** Enter alone makes a new line as Shift+Enter does (a document, not a prompt). */
   newline?: boolean;
   /** A one-line editor: every Enter sends. */
   singleLine?: boolean;
};
/**
 * "paragraph": new paragraph / list item (INSERT_PARAGRAPH). "code": leave the block if at its end after 2 empty lines
 * ($exitCode), else editor default (newline). "fence": turn the ``` line into a code block. "quote": $quoteBreak.
 */
export type EnterAction = "pick" | "send" | "fence" | "paragraph" | "code" | "quote" | "default";

/**
 * What Enter does. Enter sends in text, lists and quotes, Shift+Enter makes a new line (block); in code both make a newline.
 * With `newline` Enter also makes a new line and only Mod+Enter sends; with `singleLine` every Enter sends.
 */
export function enterAction(ctx: EnterCtx): EnterAction {
   const { menuOpen, composing, shift, mod, block } = ctx;
   if (composing) return "default";
   if (menuOpen) return "pick";
   if (mod || ctx.singleLine) return "send";
   if (block === "fence") return "fence";
   if (block === "code") return "code";
   if (!shift && !ctx.newline) return "send";
   return block === "quote" ? "quote" : "paragraph";
}

/** Language of a ``` fence line ("" if none), or null if the line is not a fence. */
export function fenceLanguage(line: string): string | null {
   const m = /^[ \t]*```([\w-]*)[ \t]*$/.exec(line);
   return m ? m[1]! : null;
}

export const lineCount = (s: string) => (s ? s.split("\n").length : 0);

/** Numeric character reference, as Lexical writes them (`&#60;`, `&#38;`, `&#91;`, `&#32;`). */
const CHAR_REF = /^&#(?:(\d{1,7})|[xX]([\da-fA-F]{1,6}));/;
const charRef = (m: RegExpExecArray) => {
   const n = m[1] ? Number(m[1]) : Number.parseInt(m[2]!, 16);
   return n <= 0x10ffff ? String.fromCodePoint(n) : null;
};

/**
 * Lexical escapes plain text on export: `*_\`~\\` with a backslash (`a_b` → `a\_b`), and `<`, `&`, `[`, `]` as numeric
 * character references (`<ref>` → `&#60;ref>`, typed `&#60;` → `&#38;#60;`). Prompts go to an Agent, so undo that
 * outside code in one pass (a decoded reference is not read again): fenced blocks and inline code spans stay verbatim.
 * Every `&#` a user types comes out as `&#38;#`, so each reference left in the export is one Lexical wrote.
 */
export function unescapeMarkdown(md: string): string {
   let out = "";
   let ref: RegExpExecArray | null;
   let fence: string | null = null;
   for (const [i, line] of md.split("\n").entries()) {
      if (i) out += "\n";
      if (fence) {
         if (line === fence) fence = null;
         out += line;
         continue;
      }
      const open = /^`{3,}/.exec(line);
      if (open) {
         fence = open[0];
         out += line;
         continue;
      }
      for (let j = 0; j < line.length; ) {
         const c = line[j]!;
         if (c === "\\" && /[*_`~\\]/.test(line[j + 1] ?? "")) {
            out += line[j + 1];
            j += 2;
         } else if (c === "&" && (ref = CHAR_REF.exec(line.slice(j))) && charRef(ref) !== null) {
            out += charRef(ref);
            j += ref[0].length;
         } else if (c === "`") {
            const run = /^`+/.exec(line.slice(j))![0];
            const end = line.indexOf(run, j + run.length);
            const stop = end < 0 ? j + run.length : end + run.length;
            out += line.slice(j, stop);
            j = stop;
         } else {
            out += c;
            j++;
         }
      }
   }
   return out;
}
