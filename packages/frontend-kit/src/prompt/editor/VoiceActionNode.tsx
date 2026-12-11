import {
   $applyNodeReplacement,
   DecoratorNode,
   type LexicalNode,
   type NodeKey,
   type SerializedLexicalNode,
   type Spread,
} from "lexical";
import type { ReactNode } from "react";
import { VoiceActionChip } from "../../voice/ActionChip";

/** A UI action of a stopped Voice Recording, as its chip in the prompt box keeps it. */
export type VoiceActionData = {
   recordingId: string;
   /** The action's line in the recording's `actions.jsonl`, from 0. */
   action: number | null;
   /** `el.select`, `panel.switch`. */
   kind: string | null;
   /** The action as the timeline says it, without ids. */
   text: string;
};

/** What the stop puts in the editor, in order: words, and the actions as chips. */
export type VoicePart = string | VoiceActionData;

type SerializedVoiceActionNode = Spread<VoiceActionData, SerializedLexicalNode>;

/**
 * A UI action of a Voice Recording between the words it was done with (ADR 0044): a chip. It has no
 * text: the message text stays as typed and spoken, and the Agent gets every action in the timeline
 * of the recording (`voice-timeline.md`). Removing the chip removes nothing from that timeline. It is
 * stored with a draft.
 */
export class VoiceActionNode extends DecoratorNode<ReactNode> {
   __data: VoiceActionData;

   static getType() {
      return "voice-action";
   }
   static clone(n: VoiceActionNode) {
      return new VoiceActionNode(n.__data, n.__key);
   }
   static importJSON(s: SerializedVoiceActionNode) {
      return $createVoiceActionNode({
         recordingId: s.recordingId,
         action: s.action ?? null,
         kind: s.kind ?? null,
         text: s.text ?? "",
      });
   }

   constructor(data: VoiceActionData, key?: NodeKey) {
      super(key);
      this.__data = data;
   }

   exportJSON(): SerializedVoiceActionNode {
      return { ...super.exportJSON(), ...this.getData() };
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
   getData() {
      return this.getLatest().__data;
   }
   getTextContent() {
      return "";
   }
   decorate() {
      return <VoiceActionChip kind={this.__data.kind} text={this.__data.text} />;
   }
}

export const $createVoiceActionNode = (data: VoiceActionData) =>
   $applyNodeReplacement(new VoiceActionNode(data));

export const $isVoiceActionNode = (n: LexicalNode | null | undefined): n is VoiceActionNode =>
   n instanceof VoiceActionNode;
