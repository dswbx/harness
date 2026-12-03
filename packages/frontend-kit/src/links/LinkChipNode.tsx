import {
   $applyNodeReplacement,
   DecoratorNode,
   type LexicalNode,
   type NodeKey,
   type SerializedLexicalNode,
   type Spread,
} from "lexical";
import type { ReactNode } from "react";
import { useChipCaret } from "../prRefs/PrRefNode";
import { LinkChip } from "./LinkChip";

export type SerializedLinkChipNode = Spread<{ url: string }, SerializedLexicalNode>;

/** A bare URL in the prompt, shown as a link chip. Its text (what is sent) is the exact URL; Backspace turns it back
 * into that text. */
export class LinkChipNode extends DecoratorNode<ReactNode> {
   __url: string;

   static getType() {
      return "link-chip";
   }
   static clone(n: LinkChipNode) {
      return new LinkChipNode(n.__url, n.__key);
   }
   static importJSON(s: SerializedLinkChipNode) {
      return $createLinkChipNode(s.url);
   }

   constructor(url: string, key?: NodeKey) {
      super(key);
      this.__url = url;
   }

   exportJSON(): SerializedLinkChipNode {
      return { ...super.exportJSON(), url: this.getURL() };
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
   getURL() {
      return this.getLatest().__url;
   }
   getTextContent() {
      return this.getURL();
   }
   decorate() {
      return <PromptLinkChip nodeKey={this.__key} url={this.__url} />;
   }
}

export const $createLinkChipNode = (url: string) => $applyNodeReplacement(new LinkChipNode(url));
export const $isLinkChipNode = (n: LexicalNode | null | undefined): n is LinkChipNode =>
   n instanceof LinkChipNode;

function PromptLinkChip({ nodeKey, url }: { nodeKey: NodeKey; url: string }) {
   const { active, onCaret } = useChipCaret(nodeKey);
   return <LinkChip url={url} prompt={{ active, onCaret }} />;
}
