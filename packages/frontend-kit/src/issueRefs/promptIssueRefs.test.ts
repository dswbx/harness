import { createHeadlessEditor } from "@lexical/headless";
import { $convertFromMarkdownString } from "@lexical/markdown";
import { registerRichText } from "@lexical/rich-text";
import {
   $createParagraphNode,
   $createTextNode,
   $getRoot,
   $getSelection,
   $isRangeSelection,
   type ElementNode,
   INSERT_PARAGRAPH_COMMAND,
   type LexicalEditor,
} from "lexical";
import { describe, expect, it } from "vitest";
import { $isLinkChipNode } from "../links/LinkChipNode";
import { registerLinkChips } from "../links/promptLinks";
import {
   $exportMarkdown,
   PROMPT_NODES,
   PROMPT_TRANSFORMERS,
   restoreSnapshot,
   snapshot,
} from "../prompt/promptMarkdown";
import { $caretToken, $replaceToken, $unchip } from "../prRefs/promptPrRefs";
import { $createIssueRefNode, $isIssueRefNode } from "./IssueRefNode";
import {
   $importIssueUrls,
   $issueKeys,
   issueAutoChips,
   registerIssueAutoChip,
} from "./promptIssueRefs";

const URL = "https://linear.app/acme/issue/ACM-7/fix-the-widget";

const newEditor = () =>
   createHeadlessEditor({
      nodes: PROMPT_NODES,
      onError: (e) => {
         throw e;
      },
   });
const run = (ed: LexicalEditor, fn: () => void) => ed.update(fn, { discrete: true });
const mdOf = (ed: LexicalEditor) => ed.getEditorState().read(() => $exportMarkdown());
/** Paragraph contents: text as is, issue chips as `[key|typed]`, link chips as `<url>`. */
const shape = (ed: LexicalEditor) =>
   ed.getEditorState().read(() =>
      ($getRoot().getChildren() as ElementNode[]).map((b) =>
         b
            .getChildren()
            .map((n) =>
               $isIssueRefNode(n)
                  ? `[${n.getIssueKey()}|${n.getTyped()}]`
                  : $isLinkChipNode(n)
                    ? `<${n.getURL()}>`
                    : n.getTextContent(),
            )
            .join(""),
      ),
   );
/** One paragraph: text, an issue chip, text. */
const withChip = (before: string, after: string, url?: string) => {
   const ed = newEditor();
   run(
      ed,
      () =>
         void $getRoot().append(
            $createParagraphNode().append(
               ...(before ? [$createTextNode(before)] : []),
               $createIssueRefNode("acm-7", url ? url : "ACM-7", url),
               ...(after ? [$createTextNode(after)] : []),
            ),
         ),
   );
   return ed;
};

describe("IssueRefNode", () => {
   it("a bare-key chip exports its key; a URL chip its exact URL", () => {
      expect(mdOf(withChip("see ", " now"))).toBe("see ACM-7 now");
      expect(mdOf(withChip("see ", " now", URL))).toBe(`see ${URL} now`);
   });
   it("JSON round trip keeps key, typed text and URL", () => {
      for (const url of [undefined, URL]) {
         const ed = withChip("see ", " now", url);
         const snap = snapshot(ed);
         const json = JSON.stringify(snap);
         expect(json).toContain('"type":"issue-ref"');
         run(ed, () => void $getRoot().clear().append($createParagraphNode()));
         expect(restoreSnapshot(ed, JSON.parse(json))).toBe(true);
         expect(shape(ed)).toEqual([`see [ACM-7|${url ?? "ACM-7"}] now`]);
         expect(mdOf(ed)).toBe(`see ${url ?? "ACM-7"} now`);
      }
   });
   it("Backspace right after a chip turns it back into the typed text", () => {
      const ed = withChip("see ", "", URL);
      run(ed, () => $getRoot().selectEnd());
      run(ed, () => expect($unchip("backward")).toBe(true));
      expect(shape(ed)).toEqual([`see ${URL}`]);
      expect(ed.getEditorState().read($issueKeys)).toEqual([]);
   });
   it("lists the chips' keys once each", () => {
      const ed = withChip("a ", " b", URL);
      run(ed, () =>
         $getRoot().append(
            $createParagraphNode().append($createIssueRefNode("ACM-7", "ACM-7")),
            $createParagraphNode().append($createIssueRefNode("ACM-9", "ACM-9")),
         ),
      );
      expect(ed.getEditorState().read($issueKeys)).toEqual(["ACM-7", "ACM-9"]);
   });
});

describe("Markdown import", () => {
   it("chips Linear URLs only (not bare keys), never in code or a link's text", () => {
      const ed = newEditor();
      run(ed, () =>
         $convertFromMarkdownString(
            `see ${URL} and ACM-8, \`${URL}\`\n\n[${URL}](https://x.dev)`,
            PROMPT_TRANSFORMERS,
            undefined,
            true,
         ),
      );
      expect(shape(ed)[0]).toBe(`see [ACM-7|${URL}] and ACM-8, ${URL}`);
      expect(mdOf(ed)).toBe(`see ${URL} and ACM-8, \`${URL}\`\n\n[${URL}](https://x.dev)`);
   });
   it("a Linear URL with a #fragment or ?query is one issue chip, with the whole URL", () => {
      const ed = newEditor();
      const frag = `${URL}#comment-1a2b`;
      const query = `${URL}?noRedirect=1`;
      run(ed, () =>
         $convertFromMarkdownString(
            `a ${frag}. b (${query})`,
            PROMPT_TRANSFORMERS,
            undefined,
            true,
         ),
      );
      expect(shape(ed)[0]).toBe(`a [ACM-7|${frag}]. b ([ACM-7|${query}])`);
   });
   it("an ordinary URL stays a link chip", () => {
      const ed = newEditor();
      run(ed, () =>
         $convertFromMarkdownString("go https://x.dev/a now", PROMPT_TRANSFORMERS, undefined, true),
      );
      expect(shape(ed)).toEqual(["go <https://x.dev/a> now"]);
   });
   it("plain text import (setText) chips Linear URLs", () => {
      const ed = newEditor();
      run(ed, () => {
         const t = $createTextNode(`a ${URL} b`);
         $getRoot().append($createParagraphNode().append(t));
         $importIssueUrls(t);
      });
      expect(shape(ed)).toEqual([`a [ACM-7|${URL}] b`]);
   });
});

describe("issueAutoChips", () => {
   const typed = (text: string, prefixes = ["ACM"]) =>
      issueAutoChips(text, text.length - 1, text.length, prefixes).map((c) => c.key);
   it("bare keys of configured prefixes, after a boundary", () => {
      expect(typed("see ACM-12 ")).toEqual(["ACM-12"]);
      expect(typed("see ACM-12,")).toEqual(["ACM-12"]);
      expect(typed("see ACM-12 ", [])).toEqual([]);
      expect(typed("see OPS-12 ")).toEqual([]);
      expect(typed("see acm-12 ")).toEqual([]);
      expect(typed("see XACM-12 ")).toEqual([]);
      // No boundary yet: the user may still be typing.
      expect(typed("see ACM-12")).toEqual([]);
   });
   it("Linear URLs for any prefix, ended by whitespace", () => {
      expect(typed(`${URL} `, [])).toEqual(["ACM-7"]);
      expect(typed(`${URL}.`, [])).toEqual([]);
      expect(typed(`(${URL})`, [])).toEqual(["ACM-7"]);
   });
   it("a paste chips whole refs without a boundary after them", () => {
      const text = `x ACM-3 ${URL}`;
      expect(issueAutoChips(text, 0, text.length, ["ACM"], true).map((c) => c.key)).toEqual([
         "ACM-3",
         "ACM-7",
      ]);
   });
});

describe("auto-chip", () => {
   const setup = (text: string, refs: { prefixes: string[]; connected: boolean }) => {
      const ed = newEditor();
      registerIssueAutoChip(ed, () => refs);
      registerLinkChips(
         ed,
         () => false,
         () => refs.connected,
      );
      run(ed, () => {
         const t = $createTextNode(text);
         $getRoot().append($createParagraphNode().append(t));
         t.selectEnd();
      });
      // A chip is made in an update of its own, after the typed one.
      const type = async (c: string) => {
         run(ed, () => void $getSelection()!.insertText(c));
         await new Promise((r) => setTimeout(r));
      };
      return { ed, type };
   };
   const caret = (ed: LexicalEditor) =>
      ed.getEditorState().read(() => {
         const s = $getSelection();
         return $isRangeSelection(s)
            ? [s.anchor.getNode().getTextContent(), s.anchor.offset]
            : null;
      });

   it("a typed key of a configured prefix chips at once; the caret stays after it", async () => {
      const { ed, type } = setup("see ACM-12", { prefixes: ["ACM"], connected: true });
      await type(" ");
      expect(shape(ed)).toEqual(["see [ACM-12|ACM-12] "]);
      expect(caret(ed)).toEqual([" ", 1]);
      expect(mdOf(ed)).toBe("see ACM-12 ");
   });
   it("reads the prefixes at each input", async () => {
      const refs = { prefixes: [] as string[], connected: true };
      const { ed, type } = setup("ACM-1", refs);
      await type(" ");
      expect(shape(ed)).toEqual(["ACM-1 "]);
      refs.prefixes = ["ACM"];
      await type("ACM-2");
      await type(" ");
      expect(shape(ed)).toEqual(["ACM-1 [ACM-2|ACM-2] "]);
   });
   it("a Linear URL becomes an issue chip, not a link chip", async () => {
      const { ed, type } = setup(URL, { prefixes: [], connected: true });
      await type(" ");
      expect(shape(ed)).toEqual([`[ACM-7|${URL}] `]);
      expect(mdOf(ed)).toBe(`${URL} `);
   });
   it("Enter right after a Linear URL (or a URL and a period) chips it", async () => {
      for (const text of [URL, `${URL}.`]) {
         const ed = newEditor();
         registerRichText(ed);
         registerIssueAutoChip(ed, () => ({ prefixes: [], connected: true }));
         run(ed, () => {
            const t = $createTextNode(`see ${text}`);
            $getRoot().append($createParagraphNode().append(t));
            t.selectEnd();
         });
         run(ed, () => void ed.dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined));
         await new Promise((r) => setTimeout(r));
         expect(shape(ed)).toEqual([`see [ACM-7|${URL}]${text.slice(URL.length)}`, ""]);
      }
   });
   it("not connected: keys stay text and a Linear URL is a link chip", async () => {
      const a = setup("ACM-3", { prefixes: ["ACM"], connected: false });
      await a.type(" ");
      expect(shape(a.ed)).toEqual(["ACM-3 "]);
      const b = setup(URL, { prefixes: [], connected: false });
      await b.type(" ");
      expect(shape(b.ed)).toEqual([`<${URL}> `]);
   });
});

describe("# menu pick", () => {
   it("replaces the token with an issue chip that sends the URL, plus a space", () => {
      const ed = newEditor();
      run(ed, () => {
         const t = $createTextNode("fix #wid");
         $getRoot().append($createParagraphNode().append(t));
         t.selectEnd();
      });
      run(ed, () => {
         const token = $caretToken()!;
         expect($replaceToken(token, { issue: { key: "ACM-7", url: URL } })).toBe(true);
      });
      expect(shape(ed)).toEqual(["fix [ACM-7|ACM-7] "]);
      expect(mdOf(ed)).toBe(`fix ${URL} `);
   });
});
