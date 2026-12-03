import { displayRef, type PrRefKey, prKey } from "@harness/api";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
   $applyNodeReplacement,
   $getNodeByKey,
   $getSelection,
   $isDecoratorNode,
   $isElementNode,
   $isNodeSelection,
   $isRangeSelection,
   BLUR_COMMAND,
   COMMAND_PRIORITY_CRITICAL,
   COMMAND_PRIORITY_LOW,
   DecoratorNode,
   FOCUS_COMMAND,
   KEY_ESCAPE_COMMAND,
   type LexicalEditor,
   type LexicalNode,
   type NodeKey,
   type PointType,
   type SerializedLexicalNode,
   type Spread,
} from "lexical";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { LinkChip } from "../links/LinkChip";
import { PrChipView, type RegisterEscape, usePrRefs } from "./prRefs";

/** `url`: added later; drafts written before have none. */
export type SerializedPrRefNode = Spread<
   { owner: string; repo: string; number: number; typed: string; url?: string },
   SerializedLexicalNode
>;

/**
 * A PR ref in the prompt, shown as a chip. Its text (what is sent) is the qualified `owner/repo#N`, whatever the user
 * typed, or, for a PR URL (`url`), that exact URL (it may point inside the PR: a commit, a comment); `typed` comes back
 * when Backspace turns the chip into text again.
 */
export class PrRefNode extends DecoratorNode<ReactNode> {
   __owner: string;
   __repo: string;
   __number: number;
   __typed: string;
   __url: string | null;

   static getType() {
      return "pr-ref";
   }
   static clone(n: PrRefNode) {
      return new PrRefNode(n.__owner, n.__repo, n.__number, n.__typed, n.__url, n.__key);
   }
   static importJSON(s: SerializedPrRefNode) {
      return $createPrRefNode(
         { repo: { owner: s.owner, name: s.repo }, number: s.number },
         s.typed,
         s.url,
      );
   }

   constructor(
      owner: string,
      repo: string,
      number: number,
      typed: string,
      url?: string | null,
      key?: NodeKey,
   ) {
      super(key);
      this.__owner = owner;
      this.__repo = repo;
      this.__number = number;
      this.__typed = typed;
      this.__url = url ?? null;
   }

   exportJSON(): SerializedPrRefNode {
      const s = this.getLatest();
      return {
         ...super.exportJSON(),
         owner: s.__owner,
         repo: s.__repo,
         number: s.__number,
         typed: s.__typed,
         ...(s.__url ? { url: s.__url } : {}),
      };
   }
   createDOM() {
      return document.createElement("span");
   }
   updateDOM() {
      return false;
   }
   isInline() {
      return true;
   }
   getRefKey(): PrRefKey {
      const s = this.getLatest();
      return { repo: { owner: s.__owner, name: s.__repo }, number: s.__number };
   }
   getTyped() {
      return this.getLatest().__typed;
   }
   getURL() {
      return this.getLatest().__url;
   }
   getTextContent() {
      return this.getURL() ?? prKey(this.getRefKey());
   }
   decorate(_editor: LexicalEditor) {
      return (
         <PromptPrChip
            nodeKey={this.__key}
            refKey={this.getRefKey()}
            typed={this.__typed}
            url={this.__url}
         />
      );
   }
}

export const $createPrRefNode = (key: PrRefKey, typed: string, url?: string | null) =>
   $applyNodeReplacement(new PrRefNode(key.repo.owner, key.repo.name, key.number, typed, url));
export const $isPrRefNode = (n: LexicalNode | null | undefined): n is PrRefNode =>
   n instanceof PrRefNode;

/**
 * The chip in the prompt: `#N` for the Session's repo, else `owner/repo#N` (plus what a URL points at). Active (popover
 * above) while the caret is next to it. Esc closes its open popover before anything else in the editor (menus, blur).
 */
function PromptPrChip({
   nodeKey,
   refKey,
   typed,
   url,
}: {
   nodeKey: NodeKey;
   refKey: PrRefKey;
   typed: string;
   url: string | null;
}) {
   const refs = usePrRefs();
   const [editor] = useLexicalComposerContext();
   const { active, onCaret } = useChipCaret(nodeKey);
   const onEscape = useCallback<RegisterEscape>(
      (handle) =>
         editor.registerCommand(
            KEY_ESCAPE_COMMAND,
            (e) => {
               if (!handle()) return false;
               e?.preventDefault();
               return true;
            },
            COMMAND_PRIORITY_CRITICAL,
         ),
      [editor],
   );
   if (!refs) return url ? <LinkChip url={url} prompt={{ active, onCaret }} /> : typed;
   return (
      <PrChipView
         refs={refs}
         prKey={refKey}
         raw={typed}
         url={url}
         text={displayRef(refKey, refs.ctx)}
         prompt={{ active, onEscape, onCaret }}
      />
   );
}

/**
 * A prompt chip's caret state: `active` while the editor has focus and the caret is next to chip `nodeKey` (or it is
 * selected); `onCaret` puts the caret before or after it.
 */
export function useChipCaret(nodeKey: NodeKey) {
   const [editor] = useLexicalComposerContext();
   const [active, setActive] = useState(false);
   useEffect(() => {
      const check = () => {
         const focused = !!editor.getRootElement()?.contains(document.activeElement);
         setActive(
            focused && editor.getEditorState().read(() => $chipAtCaret()?.getKey() === nodeKey),
         );
      };
      // On blur `activeElement` moves only after the event.
      const later = () => (setTimeout(check), false);
      check();
      const offs = [
         editor.registerUpdateListener(check),
         editor.registerCommand(FOCUS_COMMAND, later, COMMAND_PRIORITY_LOW),
         editor.registerCommand(BLUR_COMMAND, later, COMMAND_PRIORITY_LOW),
      ];
      return () => offs.forEach((off) => off());
   }, [editor, nodeKey]);
   const onCaret = useCallback(
      (side: "before" | "after") =>
         editor.update(() => {
            const n = $getNodeByKey(nodeKey);
            if (!n) return;
            if (side === "before") n.selectPrevious();
            else n.selectNext(0, 0);
         }),
      [editor, nodeKey],
   );
   return { active, onCaret };
}

/** The node right before (`before`) or after a point, or null when the point is inside text. */
export function $nodeAt(pt: PointType, side: "before" | "after"): LexicalNode | null {
   const n = pt.getNode();
   if (pt.type === "text") {
      if (side === "before") return pt.offset === 0 ? n.getPreviousSibling() : null;
      return pt.offset === n.getTextContentSize() ? n.getNextSibling() : null;
   }
   return $isElementNode(n)
      ? n.getChildAtIndex(side === "before" ? pt.offset - 1 : pt.offset)
      : null;
}

/** The chip (any inline decorator: PR or link) that is selected, or next to the collapsed caret (the one before it
 * first). */
export function $chipAtCaret(): DecoratorNode<unknown> | null {
   const sel = $getSelection();
   if ($isNodeSelection(sel)) {
      const nodes = sel.getNodes();
      return nodes.length === 1 && $isDecoratorNode(nodes[0]) ? nodes[0] : null;
   }
   if (!$isRangeSelection(sel) || !sel.isCollapsed()) return null;
   const n = [$nodeAt(sel.anchor, "before"), $nodeAt(sel.anchor, "after")].find($isDecoratorNode);
   return n ?? null;
}
