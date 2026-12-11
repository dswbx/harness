// PR ref chips in the prompt editor: Markdown import/export, Backspace back to text, auto-chip after a typed ref.

import {
   findPrRefs,
   PR_URL,
   type PrEntry,
   type PrRefContext,
   type PrRefKey,
   type PrStore,
   QUALIFIED_REF,
   qualify,
   REF_END,
   REF_START,
} from "@harness/api";
import { $isCodeNode } from "@lexical/code";
import { $isLinkNode } from "@lexical/link";
import type { TextMatchTransformer } from "@lexical/markdown";
import {
   $createTextNode,
   $getNodeByKey,
   $getSelection,
   $isNodeSelection,
   $isRangeSelection,
   $isTextNode,
   type EditorState,
   type LexicalEditor,
   type LexicalNode,
   type NodeKey,
   PASTE_TAG,
   type TextNode,
} from "lexical";
import { $createIssueRefNode, $isIssueRefNode } from "../issueRefs/IssueRefNode";
import { $createLinkChipNode, $isLinkChipNode } from "../links/LinkChipNode";
import { $createPrRefNode, $isPrRefNode, $nodeAt, PrRefNode } from "./PrRefNode";

/** `owner/repo#N`, with the same boundaries as `findPrRefs`. */
const QUALIFIED = new RegExp(`${REF_START}${QUALIFIED_REF}${REF_END}`);

const keyOf = (m: RegExpMatchArray): PrRefKey => ({
   repo: { owner: m[1]!, name: m[2]! },
   number: Number(m[3]),
});

/** Chips export as `owner/repo#N`; importing that text (restore, `setText`) gives a chip again. Never in code. */
export const PR_REF: TextMatchTransformer = {
   dependencies: [PrRefNode],
   export: (node) => ($isPrRefNode(node) ? node.getTextContent() : null),
   importRegExp: QUALIFIED,
   regExp: new RegExp(`${QUALIFIED.source}$`),
   replace: (node, m) => void node.replace($createPrRefNode(keyOf(m), m[0])),
   type: "text-match",
};

/** A PR URL, with the same boundaries as `findPrRefs`. Groups: owner, repo, number. */
const PR_URL_RE = new RegExp(`${REF_START}${PR_URL}${REF_END}`);

/** A PR URL in imported Markdown becomes a chip that keeps the exact URL (`PR_REF` exports it). Not in a link's text. */
export const PR_URL_REF: TextMatchTransformer = {
   dependencies: [PrRefNode],
   export: () => null,
   importRegExp: PR_URL_RE,
   regExp: new RegExp(`${PR_URL_RE.source}$`),
   replace: (node, m) => {
      if ($noChips(node)) return;
      node.replace($createPrRefNode(keyOf(m), m[0], m[0]));
   },
   type: "text-match",
};

/** Text where refs stay text: inline code, code blocks, links. */
export const $noChips = (n: TextNode) =>
   n.hasFormat("code") || n.getParents().some((p: LexicalNode) => $isCodeNode(p) || $isLinkNode(p));

/** Turn each `owner/repo#N` in `node` into a chip (for `setText`; Markdown import uses `PR_REF`). */
export function $importPrRefs(node: TextNode) {
   if ($noChips(node)) return;
   let rest: TextNode | undefined = node;
   for (let m: RegExpExecArray | null; rest && (m = QUALIFIED.exec(rest.getTextContent())); ) {
      const start = m.index;
      const parts: TextNode[] = rest.splitText(start, start + m[0].length);
      const target = parts[start === 0 ? 0 : 1]!;
      rest = parts[start === 0 ? 1 : 2];
      target.replace($createPrRefNode(keyOf(m), m[0]));
   }
}

/**
 * Backspace (`backward`) with the caret right after a chip (PR, issue or link), Delete (`forward`) right before one, or either with the chip
 * selected: the chip becomes the text the user typed, caret at its end (Backspace) or start. Returns whether it did.
 */
export function $unchip(dir: "backward" | "forward"): boolean {
   const sel = $getSelection();
   let node: LexicalNode | null = null;
   if ($isNodeSelection(sel)) {
      const nodes = sel.getNodes();
      if (nodes.length === 1) node = nodes[0]!;
   } else if ($isRangeSelection(sel) && sel.isCollapsed())
      node = $nodeAt(sel.anchor, dir === "backward" ? "before" : "after");
   const typed =
      $isPrRefNode(node) || $isIssueRefNode(node)
         ? node.getTyped()
         : $isLinkChipNode(node)
           ? node.getURL()
           : null;
   if (typed === null) return false;
   const text = $createTextNode(typed);
   node!.replace(text);
   if (dir === "backward") text.selectEnd();
   else text.selectStart();
   return true;
}

/** `url`: the ref is a PR URL (the chip keeps it). */
export type AutoChip = { start: number; end: number; raw: string; key: PrRefKey; url?: string };

/** Characters that end a ref the user just typed. */
export const BOUNDARY = /[\s.,;:!?)\]}'"]/;
/** Punctuation can be inside a URL (`x.dev`, `?q=1`, `:8080`), so after a typed URL it ends it only when whitespace or a
 * closing bracket/quote follows (`see https://x.dev. ` chips `https://x.dev` on the space). */
const URL_PUNCT = /[.,;:!?]/;
const URL_END = /[\s)\]}'"]/;

/**
 * Whether a ref or URL at `[start, end)` of `text` was just completed by the input `[from, to)` (`to` is the caret):
 * typed, its ending boundary character (space, punctuation) lies in the input; pasted (`paste`), all of it is in the
 * input and it ends at the caret or a boundary. `url`: it is a URL, typed, so only whitespace or a closing bracket/quote
 * ends it, after any punctuation (see `URL_END`).
 */
export function justEnded(
   text: string,
   { start, end }: { start: number; end: number },
   from: number,
   to: number,
   paste = false,
   url = false,
): boolean {
   if (paste)
      return start >= from && end <= to && (end === text.length || BOUNDARY.test(text[end]!));
   if (!url) return end >= from && end < to && BOUNDARY.test(text[end]!);
   let at = end;
   while (at < to && URL_PUNCT.test(text[at]!)) at++;
   return at >= from && at < to && URL_END.test(text[at]!);
}

/**
 * Refs in `text` that the input `[from, to)` just completed (`justEnded`) and that resolve strictly (`owner/repo#N`, a
 * known repo's exact unique name, a PR URL; never fuzzy). `to` is the caret. A bare `#N` stays text (often a list
 * item); the `#` menu is how to pick a PR in the Session's repo.
 */
export function autoChips(
   text: string,
   from: number,
   to: number,
   ctx: PrRefContext,
   paste = false,
): AutoChip[] {
   return findPrRefs(text.slice(0, to), ctx).flatMap((m) => {
      const typed = m.repo !== null && justEnded(text, m, from, to, paste, !!m.url);
      const key = typed ? qualify(m, ctx) : null;
      if (!key) return [];
      return [{ start: m.start, end: m.end, raw: m.raw, key, ...(m.url ? { url: m.url } : {}) }];
   });
}

/** Replace the ref at `c` in text node `nodeKey` with a chip, only if that text is still there; `asLink`: a link chip
 * (for a PR URL whose PR is missing). Returns whether it did. */
export function $chipRange(nodeKey: NodeKey, c: AutoChip, asLink = false): boolean {
   const node = $getNodeByKey(nodeKey);
   if (
      !$isTextNode(node) ||
      $noChips(node) ||
      node.getTextContent().slice(c.start, c.end) !== c.raw
   )
      return false;
   const parts = node.splitText(c.start, c.end);
   const target = parts[c.start === 0 ? 0 : 1]!;
   const sel = $getSelection();
   const caretIn = $isRangeSelection(sel) && sel.anchor.key === target.getKey();
   const chip =
      asLink && c.url ? $createLinkChipNode(c.url) : $createPrRefNode(c.key, c.raw, c.url);
   target.replace(chip);
   if (caretIn) chip.selectNext(0, 0);
   return true;
}

/** Calls `fn` once the store has a settled entry for each of `keys` (requests them). Returns a cancel function. */
function whenSettled(
   store: PrStore,
   keys: PrRefKey[],
   fn: (entries: PrEntry[]) => void,
): () => void {
   let done = false;
   let off = () => {};
   const check = () => {
      const entries = keys.map((k) => store.peek(k));
      if (done || entries.some((e) => e.status === "loading")) return;
      done = true;
      off();
      fn(entries);
   };
   off = store.subscribe(check);
   keys.forEach((k) => store.request(k));
   check();
   return () => {
      done = true;
      off();
   };
}

/** Text the last update input into text node `key`: `[from, to)` of its `text`; `paste`: it was pasted. */
export type InputRange = { key: NodeKey; text: string; from: number; to: number; paste: boolean };

/**
 * Where the update just input text, outside code and links (read in the new state). Typed: the caret's text node, if it
 * grew; the input starts where it differs from before and ends at the caret. Pasted: every text node the paste touched
 * (a multi-line paste makes one block per line); each one's input starts where it differs from before (all of a new
 * node) and ends at its end, or at the caret in the caret's node (text after the caret was there before).
 */
export function $inputRanges(
   prevEditorState: EditorState,
   dirtyLeaves: ReadonlySet<NodeKey>,
   paste: boolean,
): InputRange[] {
   const prevText = (key: NodeKey) =>
      prevEditorState.read(() => $getNodeByKey(key)?.getTextContent()) ?? "";
   const sel = $getSelection();
   const caret =
      $isRangeSelection(sel) && sel.isCollapsed() && sel.anchor.type === "text" ? sel.anchor : null;
   const range = (key: NodeKey, to?: number): InputRange | null => {
      const node = $getNodeByKey(key);
      if (!$isTextNode(node) || $noChips(node)) return null;
      const text = node.getTextContent();
      const prev = prevText(key);
      if (paste ? text === prev : text.length <= prev.length) return null;
      let from = 0;
      while (from < prev.length && prev[from] === text[from]) from++;
      return { key, text, from, to: to ?? text.length, paste };
   };
   if (!paste) {
      const r = caret && range(caret.key, caret.offset);
      return r ? [r] : [];
   }
   return [...dirtyLeaves].flatMap((key) => {
      const r = range(key, key === caret?.key ? caret.offset : undefined);
      return r ? [r] : [];
   });
}

/**
 * Auto-chip: when the user types a boundary character right after a strictly resolvable ref (or pastes one, on any line
 * of the paste), look the PR up and, if it exists, replace the ref text with a chip (only if that text is unchanged by
 * then). Missing or unavailable: stays text, a PR URL becomes a link chip. Also covers several characters in one update
 * (fast typing).
 */
export function registerAutoChip(
   editor: LexicalEditor,
   refs: () => { ctx: PrRefContext; store: PrStore } | null,
): () => void {
   const pending = new Set<() => void>();
   const offUpdate = editor.registerUpdateListener(
      ({ editorState, prevEditorState, dirtyLeaves, tags }) => {
         const r = refs();
         if (!r || tags.has("historic")) return;
         const ranges = editorState.read(() =>
            $inputRanges(prevEditorState, dirtyLeaves, tags.has(PASTE_TAG)),
         );
         const chips = ranges.flatMap(({ key, text, from, to, paste }) =>
            autoChips(text, from, to, r.ctx, paste).map((c) => ({ key, c })),
         );
         if (!chips.length) return;
         // Cached entries settle at once, before `cancel` is set.
         let settled = false;
         let cancel = () => {};
         cancel = whenSettled(
            r.store,
            chips.map(({ c }) => c.key),
            (entries) => {
               settled = true;
               pending.delete(cancel);
               const found = (i: number) => entries[i]!.status === "found";
               const make = chips.flatMap((x, i) =>
                  found(i) || x.c.url ? [{ ...x, link: !found(i) }] : [],
               );
               // Last first: splitting keeps the node's key on the text before, where the earlier refs are.
               if (make.length)
                  editor.update(() =>
                     make.reverse().forEach(({ key, c, link }) => $chipRange(key, c, link)),
                  );
            },
         );
         if (!settled) pending.add(cancel);
      },
   );
   return () => {
      offUpdate();
      pending.forEach((cancel) => cancel());
   };
}

/** The run of non-space characters ending at the caret (from a space or `(`) when it starts with `/` (the command
 * menu), contains `#` (the PR menu) or starts with an upper case `KEY-` (the issue menu), and is followed by nothing or a space; never in code or links.
 * `start`/`end` are offsets in text node `nodeKey`. */
export type CaretToken = { nodeKey: NodeKey; start: number; end: number; text: string };

/** What a menu pick puts in place of the token: a PR chip, an issue chip, or text. */
export type TokenReplacement =
   | { pr: PrRefKey; typed: string }
   | { issue: { key: string; url: string } }
   | { text: string };

export function $caretToken(): CaretToken | null {
   const sel = $getSelection();
   if (!$isRangeSelection(sel) || !sel.isCollapsed() || sel.anchor.type !== "text") return null;
   const node = sel.anchor.getNode();
   if (!$isTextNode(node) || $noChips(node)) return null;
   const text = node.getTextContent();
   const end = sel.anchor.offset;
   if (end < text.length && !/\s/.test(text[end]!)) return null;
   const before = text.slice(0, end);
   const start = Math.max(before.search(/[^\s(]*$/), 0);
   const token = before.slice(start);
   return token.includes("#") || token.startsWith("/") || /^[A-Z][A-Z0-9_]*-/.test(token)
      ? { nodeKey: node.getKey(), start, end, text: token }
      : null;
}

/**
 * Replace `token` with a chip of `pr` or `issue` (its key and URL; the chip sends the URL) plus a space (caret after the
 * space), or with `text` (caret after it). Only if the token is still there as it was (same text, still ending there).
 * Returns whether it did.
 */
export function $replaceToken(token: CaretToken, by: TokenReplacement): boolean {
   const node = $getNodeByKey(token.nodeKey);
   const text = $isTextNode(node) ? node.getTextContent() : "";
   if (
      !$isTextNode(node) ||
      text.slice(token.start, token.end) !== token.text ||
      /\S/.test(text[token.end] ?? " ")
   )
      return false;
   if ("text" in by) {
      node.spliceText(token.start, token.end - token.start, by.text, true);
      return true;
   }
   const parts = node.splitText(token.start, token.end);
   const target = parts[token.start === 0 ? 0 : 1]!;
   const chip =
      "issue" in by
         ? $createIssueRefNode(by.issue.key, by.issue.key, by.issue.url)
         : $createPrRefNode(by.pr, by.typed);
   target.replace(chip);
   const next = chip.getNextSibling();
   if ($isTextNode(next) && next.getTextContent().startsWith(" ")) next.select(1, 1);
   else {
      const space = $createTextNode(" ");
      chip.insertAfter(space);
      space.select(1, 1);
   }
   return true;
}
