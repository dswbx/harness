import { type RefObject, useLayoutEffect, useRef } from "react";
import { getDraft, setDraft } from "./drafts";
import type { PromptEditorHandle } from "./PromptEditor";

/**
 * The half-written prompt of this composer: loaded into the editor when `key` changes, saved on every
 * change after (`saveDraft`, called with the new text; an empty text clears the draft). A stored draft
 * this build cannot read stays stored until the user writes something: the empty box does not clear it.
 */
export function useDraft(key: string, editor: RefObject<PromptEditorHandle | null>) {
   const loaded = useRef<{ key: string; unread: boolean } | null>(null);
   useLayoutEffect(() => {
      const ok = editor.current?.load(getDraft(key)) ?? true;
      loaded.current = { key, unread: !ok };
   }, [key, editor]);
   return (t: string) => {
      const l = loaded.current;
      if (l?.key !== key) return;
      // Voice action chips have no text: a box with only chips is not empty.
      const keep = !!t.trim() || editor.current?.isEmpty() === false;
      if (!keep && l.unread) return;
      l.unread = false;
      setDraft(key, keep ? (editor.current?.snapshot() ?? null) : null);
   };
}
