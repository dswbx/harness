import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
   $applyNodeReplacement,
   COMMAND_PRIORITY_CRITICAL,
   DecoratorNode,
   KEY_ESCAPE_COMMAND,
   type LexicalEditor,
   type LexicalNode,
   type NodeKey,
   type SerializedLexicalNode,
   type Spread,
} from "lexical";
import { type ReactNode, useCallback } from "react";
import { LinkChip } from "../links/LinkChip";
import { useChipCaret } from "../prRefs/PrRefNode";
import type { RegisterEscape } from "../prRefs/prRefs";
import { IssueChipView, useIssueRefs } from "./issueRefs";

export type SerializedIssueRefNode = Spread<
   { key: string; typed: string; url?: string },
   SerializedLexicalNode
>;

/**
 * A Linear issue ref in the prompt, shown as a chip. Its text (what is sent) is the Linear URL (`url`) when it came from
 * one or from the `#` menu, else the key (`HAR-12`); `typed` comes back when Backspace turns the chip into text again.
 */
export class IssueRefNode extends DecoratorNode<ReactNode> {
   __issue: string;
   __typed: string;
   __url: string | null;

   static getType() {
      return "issue-ref";
   }
   static clone(n: IssueRefNode) {
      return new IssueRefNode(n.__issue, n.__typed, n.__url, n.__key);
   }
   static importJSON(s: SerializedIssueRefNode) {
      return $createIssueRefNode(s.key, s.typed, s.url);
   }

   constructor(issue: string, typed: string, url?: string | null, key?: NodeKey) {
      super(key);
      this.__issue = issue.toUpperCase();
      this.__typed = typed;
      this.__url = url ?? null;
   }

   exportJSON(): SerializedIssueRefNode {
      const s = this.getLatest();
      return {
         ...super.exportJSON(),
         key: s.__issue,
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
   /** The issue key, upper case. */
   getIssueKey() {
      return this.getLatest().__issue;
   }
   getTyped() {
      return this.getLatest().__typed;
   }
   getURL() {
      return this.getLatest().__url;
   }
   getTextContent() {
      return this.getURL() ?? this.getIssueKey();
   }
   decorate(_editor: LexicalEditor) {
      return (
         <PromptIssueChip
            nodeKey={this.__key}
            issueKey={this.__issue}
            typed={this.__typed}
            url={this.__url}
         />
      );
   }
}

export const $createIssueRefNode = (key: string, typed: string, url?: string | null) =>
   $applyNodeReplacement(new IssueRefNode(key, typed, url));
export const $isIssueRefNode = (n: LexicalNode | null | undefined): n is IssueRefNode =>
   n instanceof IssueRefNode;

/** The chip in the prompt; without an `IssueRefProvider` a link chip (a URL) or the typed text. */
function PromptIssueChip({
   nodeKey,
   issueKey,
   typed,
   url,
}: {
   nodeKey: NodeKey;
   issueKey: string;
   typed: string;
   url: string | null;
}) {
   const refs = useIssueRefs();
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
      <IssueChipView
         refs={refs}
         issueKey={issueKey}
         url={url}
         prompt={{ active, onEscape, onCaret }}
      />
   );
}
