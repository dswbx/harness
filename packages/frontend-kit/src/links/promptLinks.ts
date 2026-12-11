// Link chips in the prompt editor: Markdown import/export and auto-chip after a typed, pasted or Entered bare URL.
// Backspace back to text is `$unchip` (promptPrRefs.ts), shared with PR chips.

import { BARE_URL, findUrls, isLinearUrl, isPrUrl, type UrlMatch } from "@harness/api";
import type { TextMatchTransformer } from "@lexical/markdown";
import {
   $getNodeByKey,
   $getSelection,
   $isElementNode,
   $isRangeSelection,
   $isTextNode,
   type EditorState,
   type LexicalEditor,
   type LexicalNode,
   type NodeKey,
   PASTE_TAG,
} from "lexical";
import { $inputRanges, $noChips, justEnded } from "../prRefs/promptPrRefs";
import { $createLinkChipNode, $isLinkChipNode, LinkChipNode } from "./LinkChipNode";

/** A bare URL, starting at the start, after whitespace or `(` (as `findUrls`). */
const URL_RE = new RegExp(String.raw`(?<=^|[\s(])${BARE_URL}`);

/** A bare URL in imported Markdown becomes a link chip; it exports as the exact URL. Not in code or a link's text. List
 * it after `PR_URL_REF`: at the same place the earlier transformer wins, so a PR URL stays a PR chip. */
export const LINK_CHIP: TextMatchTransformer = {
   dependencies: [LinkChipNode],
   export: (node) => ($isLinkChipNode(node) ? node.getURL() : null),
   importRegExp: URL_RE,
   regExp: new RegExp(`${URL_RE.source}$`),
   replace: (node, m) => {
      if ($noChips(node)) return;
      node.replace($createLinkChipNode(m[0]));
   },
   type: "text-match",
};

/**
 * Bare URLs in `text` that the input `[from, to)` just completed (a boundary typed after them, or pasted whole; `to` is
 * the caret). `skip`: URLs left to another chip (PR URLs, while PR chips work).
 */
export function linkChips(
   text: string,
   from: number,
   to: number,
   { paste = false, skip = () => false }: { paste?: boolean; skip?: (url: string) => boolean } = {},
): UrlMatch[] {
   return findUrls(text).filter((m) => !skip(m.url) && justEnded(text, m, from, to, paste, true));
}

/** Replace URL `m` in text node `nodeKey` with a link chip, only if that text is still there. Returns whether it did. */
export function $chipUrl(nodeKey: NodeKey, m: UrlMatch): boolean {
   const node = $getNodeByKey(nodeKey);
   if (
      !$isTextNode(node) ||
      $noChips(node) ||
      node.getTextContent().slice(m.start, m.end) !== m.url
   )
      return false;
   const parts = node.splitText(m.start, m.end);
   const target = parts[m.start === 0 ? 0 : 1]!;
   const sel = $getSelection();
   const caretIn = $isRangeSelection(sel) && sel.anchor.key === target.getKey();
   const chip = $createLinkChipNode(m.url);
   target.replace(chip);
   if (caretIn) chip.selectNext(0, 0);
   return true;
}

/** The block (paragraph, list item, ...) holding `n`. */
const blockOf = (n: LexicalNode) =>
   [n, ...n.getParents()].find((p) => $isElementNode(p) && !p.isInline()) ?? null;

/** After Enter: the caret is at the start of a new block; the text that ended the block before it. */
export function $enteredAfter(prev: EditorState): { key: NodeKey; text: string } | null {
   const sel = $getSelection();
   if (!$isRangeSelection(sel) || !sel.isCollapsed() || sel.anchor.offset !== 0) return null;
   const block = blockOf(sel.anchor.getNode());
   if (!block || prev.read(() => $getNodeByKey(block.getKey())) !== null) return null;
   const last = block.getPreviousSibling();
   const end = $isElementNode(last) ? last.getLastDescendant() : null;
   return $isTextNode(end) && !$noChips(end)
      ? { key: end.getKey(), text: end.getTextContent() }
      : null;
}

/**
 * Auto-chip for bare URLs: a URL becomes a link chip when the user types whitespace or a closing bracket/quote
 * after it (and after any punctuation, which stays text), pastes it (on any line of the paste), or presses Enter right after it or its trailing punctuation (new paragraph or list item).
 * `skipPrUrls`: PR URLs are left to the PR auto-chip (it makes a link chip when the PR is missing); `skipIssueUrls`:
 * Linear issue URLs are left to the issue auto-chip. Undo/redo never chips.
 */
export function registerLinkChips(
   editor: LexicalEditor,
   skipPrUrls: () => boolean,
   skipIssueUrls: () => boolean = () => false,
): () => void {
   return editor.registerUpdateListener(({ editorState, prevEditorState, dirtyLeaves, tags }) => {
      if (tags.has("historic")) return;
      const pr = skipPrUrls();
      const issue = skipIssueUrls();
      const skip =
         pr || issue
            ? (url: string) => (pr && isPrUrl(url)) || (issue && isLinearUrl(url))
            : undefined;
      const found = editorState.read(() => {
         const entered = $enteredAfter(prevEditorState);
         if (entered) {
            const { key, text } = entered;
            return findUrls(text)
               .filter((m) => /^[.,;:!?]*$/.test(text.slice(m.end)) && !skip?.(m.url))
               .map((m) => ({ key, m }));
         }
         return $inputRanges(prevEditorState, dirtyLeaves, tags.has(PASTE_TAG)).flatMap(
            ({ key, text, from, to, paste }) =>
               linkChips(text, from, to, { paste, skip }).map((m) => ({ key, m })),
         );
      });
      if (!found.length) return;
      // Last first: splitting keeps the node's key on the text before, where the earlier URLs are.
      editor.update(() => found.reverse().forEach(({ key, m }) => $chipUrl(key, m)));
   });
}
