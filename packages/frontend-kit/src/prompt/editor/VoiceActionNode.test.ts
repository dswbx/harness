import { createHeadlessEditor } from "@lexical/headless";
import { $createParagraphNode, $createTextNode, $getRoot } from "lexical";
import { describe, expect, it } from "vitest";
import { $exportMarkdown } from "../promptMarkdown";
import { config } from "./config";
import {
   $createVoiceActionNode,
   $isVoiceActionNode,
   type VoiceActionData,
} from "./VoiceActionNode";

const editor = () => createHeadlessEditor({ nodes: config.nodes });

const chip: VoiceActionData = {
   kind: "el.select",
   text: 'selected rect "Card"',
};

describe("VoiceActionNode", () => {
   it("has no text: the Markdown (the message text) is the words only", () => {
      const ed = editor();
      ed.update(
         () =>
            void $getRoot().append(
               $createParagraphNode().append(
                  $createTextNode("Make this "),
                  $createVoiceActionNode(chip),
                  $createTextNode("bigger."),
               ),
            ),
         { discrete: true },
      );
      expect(ed.getEditorState().read(() => $exportMarkdown())).toBe("Make this bigger.");
      expect(ed.getEditorState().read(() => $getRoot().getTextContent())).toBe("Make this bigger.");
   });

   it("a draft with chips loads with them; an older chip with more fields and an older draft without chips load", () => {
      const ed = editor();
      ed.update(
         () =>
            void $getRoot().append(
               $createParagraphNode().append($createTextNode("Hi "), $createVoiceActionNode(chip)),
            ),
         { discrete: true },
      );
      const json = JSON.stringify(ed.getEditorState().toJSON());
      const back = editor();
      back.setEditorState(back.parseEditorState(json));
      const data = back.getEditorState().read(() => {
         const node = $getRoot().getFirstDescendant()?.getNextSibling();
         return $isVoiceActionNode(node) ? node.getData() : null;
      });
      expect(data).toEqual(chip);

      // A chip from an older build, with the fields it no longer keeps, loads with its kind and text.
      const olderChip = {
         ...chip,
         type: "voice-action",
         version: 1,
         recordingId: "rec_1",
         action: 2,
      };
      const withOldChip = editor();
      withOldChip.setEditorState(
         withOldChip.parseEditorState(
            JSON.stringify({
               root: {
                  type: "root",
                  version: 1,
                  direction: null,
                  format: "",
                  indent: 0,
                  children: [
                     {
                        type: "paragraph",
                        version: 1,
                        direction: null,
                        format: "",
                        indent: 0,
                        textFormat: 0,
                        textStyle: "",
                        children: [olderChip],
                     },
                  ],
               },
            }),
         ),
      );
      expect(
         withOldChip.getEditorState().read(() => {
            const node = $getRoot().getFirstDescendant();
            return $isVoiceActionNode(node) ? node.getData() : null;
         }),
      ).toEqual(chip);

      const old = {
         root: {
            type: "root",
            version: 1,
            direction: null,
            format: "",
            indent: 0,
            children: [
               {
                  type: "paragraph",
                  version: 1,
                  direction: null,
                  format: "",
                  indent: 0,
                  textFormat: 0,
                  textStyle: "",
                  children: [
                     {
                        type: "text",
                        version: 1,
                        text: "Fix the login page:",
                        format: 0,
                        detail: 0,
                        mode: "normal",
                        style: "",
                     },
                  ],
               },
            ],
         },
      };
      const older = editor();
      older.setEditorState(older.parseEditorState(JSON.stringify(old)));
      expect(older.getEditorState().read(() => $getRoot().getTextContent())).toBe(
         "Fix the login page:",
      );
   });
});
