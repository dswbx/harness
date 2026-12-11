import {
   $applyNodeReplacement,
   DecoratorNode,
   type LexicalNode,
   type NodeKey,
   type SerializedLexicalNode,
   type Spread,
} from "lexical";
import type { ReactNode } from "react";
import { VoiceLiveText } from "../../voice/VoiceLiveText";
import { VOICE_LIVE } from "../promptMarkdown";

type SerializedVoiceLiveNode = Spread<
   { space: boolean; underline: boolean },
   SerializedLexicalNode
>;

/**
 * Where a running Voice Recording puts its text (ADR 0044): the live words show here, at the caret, and
 * the stop puts the words and action chips here. It has no text of its own (nothing is sent), and it is never stored.
 */
export class VoiceLiveNode extends DecoratorNode<ReactNode> {
   __space: boolean;
   __underline: boolean;

   static getType() {
      return VOICE_LIVE;
   }
   static clone(n: VoiceLiveNode) {
      return new VoiceLiveNode(n.__space, n.__underline, n.__key);
   }
   static importJSON(s: SerializedVoiceLiveNode) {
      return $createVoiceLiveNode(s.space, s.underline);
   }

   constructor(space: boolean, underline: boolean, key?: NodeKey) {
      super(key);
      this.__space = space;
      this.__underline = underline;
   }

   exportJSON(): SerializedVoiceLiveNode {
      const s = this.getLatest();
      return { ...super.exportJSON(), space: s.__space, underline: s.__underline };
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
   getTextContent() {
      return "";
   }
   /** A space goes before the text (it would touch a word). */
   getSpace() {
      return this.getLatest().__space;
   }
   decorate() {
      return <VoiceLiveText space={this.__space} underline={this.__underline} />;
   }
}

export const $createVoiceLiveNode = (space: boolean, underline: boolean) =>
   $applyNodeReplacement(new VoiceLiveNode(space, underline));

export const $isVoiceLiveNode = (n: LexicalNode | null | undefined): n is VoiceLiveNode =>
   n instanceof VoiceLiveNode;
