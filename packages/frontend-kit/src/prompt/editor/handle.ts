import type { Transformer } from "@lexical/markdown";
import {
   $createParagraphNode,
   $createTextNode,
   $getRoot,
   $isTextNode,
   $setSelection,
   CLEAR_HISTORY_COMMAND,
   type LexicalEditor,
} from "lexical";
import { $importIssueUrls } from "../../issueRefs/promptIssueRefs";
import { $importPrRefs, $replaceToken } from "../../prRefs/promptPrRefs";
import type { PromptEditorHandle } from "../PromptEditor";
import { $exportMarkdown, $importMarkdown, restoreSnapshot, snapshot } from "../promptMarkdown";

function $reset() {
   const para = $createParagraphNode();
   $getRoot().clear().append(para);
   return para;
}

/** `transformers`: the Markdown the editor reads and writes (a document's also has headings). */
export function handle(editor: LexicalEditor, transformers: Transformer[]): PromptEditorHandle {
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
