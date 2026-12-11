// Linear issue chips in the prompt editor: Markdown import/export, auto-chip after a typed or pasted ref.
// Backspace back to text is `$unchip` (promptPrRefs.ts), shared with PR and link chips.

import { findIssueRefs, LINEAR_URL } from "@harness/api";
import type { TextMatchTransformer } from "@lexical/markdown";
import {
   $getNodeByKey,
   $getRoot,
   $getSelection,
   $isElementNode,
   $isRangeSelection,
   $isTextNode,
   type LexicalEditor,
   type LexicalNode,
   type NodeKey,
   PASTE_TAG,
   type TextNode,
} from "lexical";
import { $enteredAfter } from "../links/promptLinks";
import { $inputRanges, $noChips, justEnded } from "../prRefs/promptPrRefs";
import { $createIssueRefNode, $isIssueRefNode, IssueRefNode } from "./IssueRefNode";

/** A Linear issue URL, starting at the start, after whitespace or `(`, not followed by a word character (as `findIssueRefs`). */
const URL_RE = new RegExp(String.raw`(?<=^|[\s(])${LINEAR_URL}(?!\w)`, "i");

/**
 * Chips export as their URL (from a URL or the `#` menu) or their key. Importing Markdown re-chips Linear URLs only:
 * bare keys depend on the prefixes, so they chip by auto-chip and from the editor's JSON snapshot. List it before
 * `LINK_CHIP`: at the same place the earlier transformer wins. Never in code or a link's text.
 */
export const ISSUE_URL_REF: TextMatchTransformer = {
   dependencies: [IssueRefNode],
   export: (node) => ($isIssueRefNode(node) ? node.getTextContent() : null),
   importRegExp: URL_RE,
   regExp: new RegExp(`${URL_RE.source}$`, "i"),
   replace: (node, m) => {
      if ($noChips(node)) return;
      node.replace($createIssueRefNode(m[2]!, m[0], m[0]));
   },
   type: "text-match",
};

/** A ref the auto-chip turns into a chip. `url`: it is a Linear URL (the chip keeps it). */
export type IssueAutoChip = { start: number; end: number; raw: string; key: string; url?: string };

/**
 * Issue refs in `text` that the input `[from, to)` just completed (`justEnded`: typed boundary after it, or pasted
 * whole); `to` is the caret. Bare keys only for `prefixes`; Linear URLs always.
 */
export function issueAutoChips(
   text: string,
   from: number,
   to: number,
   prefixes: readonly string[],
   paste = false,
): IssueAutoChip[] {
   return findIssueRefs(text.slice(0, to), prefixes).flatMap((m) =>
      justEnded(text, m, from, to, paste, !!m.url)
         ? [
              {
                 start: m.start,
                 end: m.end,
                 raw: text.slice(m.start, m.end),
                 key: m.key,
                 ...(m.url ? { url: m.url } : {}),
              },
           ]
         : [],
   );
}

/** Replace ref `c` in text node `nodeKey` with a chip, only if that text is still there. Returns whether it did. */
export function $chipIssue(nodeKey: NodeKey, c: IssueAutoChip): boolean {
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
   const chip = $createIssueRefNode(c.key, c.raw, c.url);
   target.replace(chip);
   if (caretIn) chip.selectNext(0, 0);
   return true;
}

/**
 * Auto-chip: when the user types a boundary right after an issue ref (a bare key of a configured prefix, or a Linear
 * URL), or pastes one (any line of the paste), the ref becomes a chip at once; the chip shows whether the issue exists.
 * Only while Linear is connected (`refs().connected`); the prefixes are read at each input. Undo/redo never chips.
 */
export function registerIssueAutoChip(
   editor: LexicalEditor,
   refs: () => { prefixes: readonly string[]; connected: boolean } | null,
): () => void {
   return editor.registerUpdateListener(({ editorState, prevEditorState, dirtyLeaves, tags }) => {
      const r = refs();
      if (!r?.connected || tags.has("historic")) return;
      const found = editorState.read(() => {
         // Enter right after a ref (or its trailing punctuation) chips it, as for link chips.
         const entered = $enteredAfter(prevEditorState);
         if (entered) {
            const { key, text } = entered;
            // A space after the text stands for the Enter, as the typed boundary.
            return issueAutoChips(`${text} `, text.length, text.length + 1, r.prefixes)
               .filter((c) => /^[.,;:!?]*$/.test(text.slice(c.end)))
               .map((c) => ({ key, c }));
         }
         return $inputRanges(prevEditorState, dirtyLeaves, tags.has(PASTE_TAG)).flatMap(
            ({ key, text, from, to, paste }) =>
               issueAutoChips(text, from, to, r.prefixes, paste).map((c) => ({ key, c })),
         );
      });
      if (!found.length) return;
      // Last first: splitting keeps the node's key on the text before, where the earlier refs are.
      editor.update(() => found.reverse().forEach(({ key, c }) => $chipIssue(key, c)));
   });
}

/** Turn each Linear URL in `node` into a chip (for `setText`; Markdown import uses `ISSUE_URL_REF`). */
export function $importIssueUrls(node: TextNode) {
   if ($noChips(node)) return;
   let rest: TextNode | undefined = node;
   for (let m: RegExpExecArray | null; rest && (m = URL_RE.exec(rest.getTextContent())); ) {
      const start = m.index;
      const parts: TextNode[] = rest.splitText(start, start + m[0].length);
      const target = parts[start === 0 ? 0 : 1]!;
      rest = parts[start === 0 ? 1 : 2];
      target.replace($createIssueRefNode(m[2]!, m[0], m[0]));
   }
}

/** The issue keys of the chips in the editor, upper case, each once, in order (call inside read/update). */
export function $issueKeys(): string[] {
   const keys = new Set<string>();
   const walk = (n: LexicalNode) => {
      if ($isIssueRefNode(n)) keys.add(n.getIssueKey());
      else if ($isElementNode(n)) n.getChildren().forEach(walk);
   };
   walk($getRoot());
   return [...keys];
}
