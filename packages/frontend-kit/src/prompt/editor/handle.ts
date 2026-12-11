import type { Transformer } from "@lexical/markdown";
import {
   $createParagraphNode,
   $createTextNode,
   $getNodeByKey,
   $getRoot,
   $getSelection,
   $isElementNode,
   $isRangeSelection,
   $isTextNode,
   $setSelection,
   CLEAR_HISTORY_COMMAND,
   type EditorState,
   HISTORIC_TAG,
   type LexicalEditor,
   type LexicalNode,
   type NodeKey,
   type PointType,
   type RangeSelection,
} from "lexical";
import { $importIssueUrls } from "../../issueRefs/promptIssueRefs";
import { $importPrRefs, $replaceToken } from "../../prRefs/promptPrRefs";
import type { PromptEditorHandle } from "../PromptEditor";
import { $exportMarkdown, $importMarkdown, restoreSnapshot, snapshot } from "../promptMarkdown";
import { $createVoiceActionNode, $isVoiceActionNode, type VoicePart } from "./VoiceActionNode";
import { $createVoiceLiveNode, $isVoiceLiveNode } from "./VoiceLiveNode";

function $reset() {
   const para = $createParagraphNode();
   $getRoot().clear().append(para);
   return para;
}

/** The character before a caret point, "" at the start of a paragraph. */
function charBefore(p: PointType): string {
   const node = p.getNode();
   if ($isTextNode(node)) return node.getTextContent().slice(0, p.offset).slice(-1);
   const prev = p.offset > 0 && $isElementNode(node) ? node.getChildAtIndex(p.offset - 1) : null;
   return prev ? prev.getTextContent().slice(-1) : "";
}

/** The selection, else the end of the text; collapsed to its end (selected text stays). */
function $caretOrEnd(): RangeSelection | null {
   let sel = $getSelection();
   if (!$isRangeSelection(sel)) {
      $getRoot().selectEnd();
      sel = $getSelection();
   }
   if (!$isRangeSelection(sel)) return null;
   if (!sel.isCollapsed()) {
      const end = sel.isBackward() ? sel.anchor : sel.focus;
      const start = end === sel.anchor ? sel.focus : sel.anchor;
      start.set(end.key, end.offset, end.type);
   }
   return sel;
}

/** Whether text put at the caret needs a space before it (it would touch a word). */
const $needsSpace = (sel: RangeSelection) => {
   const before = charBefore(sel.anchor);
   return !!before && !/\s/.test(before);
};

/**
 * The nodes of a stopped recording: its words as text, its actions as chips. Words join with one space;
 * before a chip there is a space, after it none (the chip has a margin; the message text stays clean).
 * `space`: a space first (it would touch a word).
 */
function $voiceNodes(parts: VoicePart[], space: boolean): LexicalNode[] {
   const out: LexicalNode[] = [];
   let text = space ? " " : "";
   let last: "none" | "text" | "chip" = "none";
   for (const p of parts) {
      if (typeof p === "string") {
         const t = p.trim();
         if (!t) continue;
         text += (last === "text" ? " " : "") + t;
         last = "text";
         continue;
      }
      if (last === "text") text += " ";
      if (text) out.push($createTextNode(text));
      text = "";
      out.push($createVoiceActionNode(p));
      last = "chip";
   }
   if (text) out.push($createTextNode(text));
   return out;
}

/** Whether the editor has no text and no voice action chip. */
const $isEmpty = () => !$getRoot().getTextContent().trim() && !$hasVoiceChip();

function $hasVoiceChip(): boolean {
   const walk = (n: LexicalNode): boolean =>
      $isVoiceActionNode(n) || ($isElementNode(n) && n.getChildren().some(walk));
   return walk($getRoot());
}

/** `transformers`: the Markdown the editor reads and writes (a document's also has headings). */
export function handle(editor: LexicalEditor, transformers: Transformer[]): PromptEditorHandle {
   /** A running Voice Recording: where its live text shows, and the content before it started. */
   let voice: { key: NodeKey | null; before: EditorState } | null = null;
   return {
      getMarkdown: () => editor.getEditorState().read(() => $exportMarkdown(transformers)),
      setText: (text) => {
         editor.update(() => {
            const t = $createTextNode(text);
            const para = $reset().append(t);
            $importPrRefs(t);
            for (const n of para.getChildren()) if ($isTextNode(n)) $importIssueUrls(n);
            $getRoot().selectEnd();
         });
         editor.focus();
      },
      startVoice: () => {
         if (voice) return;
         const before = editor.getEditorState();
         let key: NodeKey | null = null;
         // Historic: not in the undo history (undo after the stop goes back to before the text).
         editor.update(
            () => {
               const sel = $caretOrEnd();
               if (!sel) return;
               const hadText = $getRoot().getTextContent().trim() !== "";
               const node = $createVoiceLiveNode($needsSpace(sel), hadText);
               sel.insertNodes([node]);
               key = node.getKey();
            },
            { discrete: true, tag: HISTORIC_TAG },
         );
         voice = { key, before };
         editor.setEditable(false);
      },
      endVoice: (parts) => {
         const v = voice;
         voice = null;
         editor.setEditable(true);
         if (!v) return;
         const live = () => editor.getEditorState().read(() => !!v.key && !!$getNodeByKey(v.key));
         if (parts === null) {
            // The box as it was before; unless its content was replaced meanwhile (a draft loaded).
            if (live()) editor.setEditorState(v.before, { tag: HISTORIC_TAG });
         } else {
            // One update: one undo step takes the whole recording out (words and chips).
            editor.update(() => {
               const node = v.key ? $getNodeByKey(v.key) : null;
               if ($isVoiceLiveNode(node)) {
                  const nodes = $voiceNodes(parts, node.getSpace());
                  const lastNode = nodes.at(-1);
                  if (!lastNode) return void node.remove();
                  let at: LexicalNode = node;
                  for (const n of nodes) at = at.insertAfter(n);
                  node.remove();
                  if ($isTextNode(lastNode)) lastNode.select();
                  else lastNode.selectNext(0, 0);
                  return;
               }
               const sel = $caretOrEnd();
               if (sel) sel.insertNodes($voiceNodes(parts, $needsSpace(sel)));
            });
         }
         editor.focus();
      },
      isEmpty: () => editor.getEditorState().read($isEmpty),
      snapshot: () => snapshot(editor),
      restore: (s) => void restoreSnapshot(editor, s),
      load: (s) => {
         if (s) {
            try {
               editor.setEditorState(editor.parseEditorState(s));
               return true;
            } catch {
               // A draft this build cannot read (a newer or an older editor): start empty.
            }
         }
         editor.update(() => {
            $reset();
            $setSelection(null);
         });
         return !s;
      },
      loadMarkdown: (md) => {
         // Discrete: committed before the history is cleared, so undo cannot go back past the load.
         editor.update(
            () => {
               $importMarkdown(md, transformers);
               $setSelection(null);
            },
            { discrete: true },
         );
         editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
      },
      clear: () => {
         const root = editor.getRootElement();
         const focused = !!root && root.contains(document.activeElement);
         editor.update(() => {
            const para = $reset();
            if (focused) para.select();
            else $setSelection(null);
         });
      },
      focus: () => editor.focus(),
      replaceToken: (token, by) => {
         editor.update(() => void $replaceToken(token, by));
         editor.focus();
      },
   };
}
