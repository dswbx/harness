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
   type NodeKey,
   type PointType,
   type RangeSelection,
} from "lexical";
import { $importPrRefs, $replaceToken } from "../../prRefs/promptPrRefs";
import type { PromptEditorHandle } from "../PromptEditor";
import { $exportMarkdown, $importMarkdown, restoreSnapshot, snapshot } from "../promptMarkdown";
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

/** `transformers`: the Markdown the editor reads and writes (a document's also has headings). */
export function handle(editor: LexicalEditor, transformers: Transformer[]): PromptEditorHandle {
   /** A running Voice Recording: where its live text shows, and the content before it started. */
   let voice: { key: NodeKey | null; before: EditorState } | null = null;
   return {
      getMarkdown: () => editor.getEditorState().read(() => $exportMarkdown(transformers)),
      setText: (text) => {
         editor.update(() => {
            const t = $createTextNode(text);
            $reset().append(t);
            $importPrRefs(t);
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
      endVoice: (text) => {
         const v = voice;
         voice = null;
         editor.setEditable(true);
         if (!v) return;
         const live = () => editor.getEditorState().read(() => !!v.key && !!$getNodeByKey(v.key));
         if (text === null) {
            // The box as it was before; unless its content was replaced meanwhile (a draft loaded).
            if (live()) editor.setEditorState(v.before, { tag: HISTORIC_TAG });
         } else {
            editor.update(() => {
               const node = v.key ? $getNodeByKey(v.key) : null;
               if ($isVoiceLiveNode(node)) {
                  const t = $createTextNode(node.getSpace() ? ` ${text}` : text);
                  node.replace(t);
                  t.select();
                  return;
               }
               const sel = $caretOrEnd();
               sel?.insertText($needsSpace(sel) ? ` ${text}` : text);
            });
         }
         editor.focus();
      },
      snapshot: () => snapshot(editor),
      restore: (s) => void restoreSnapshot(editor, s),
      load: (s) => {
         if (s) {
            try {
               editor.setEditorState(editor.parseEditorState(s));
               return;
            } catch {
               // A draft from an older editor that no longer parses: start empty.
            }
         }
         editor.update(() => {
            $reset();
            $setSelection(null);
         });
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
