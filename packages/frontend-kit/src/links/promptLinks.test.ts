import { $createCodeNode } from "@lexical/code";
import { createHeadlessEditor } from "@lexical/headless";
import { $createListItemNode, $createListNode } from "@lexical/list";
import { registerRichText } from "@lexical/rich-text";
import {
   $addUpdateTag,
   $createParagraphNode,
   $createTextNode,
   $getRoot,
   $getSelection,
   $isRangeSelection,
   type ElementNode,
   INSERT_PARAGRAPH_COMMAND,
   type LexicalEditor,
   PASTE_TAG,
   type ParagraphNode,
} from "lexical";
import { describe, expect, it } from "vitest";
import {
   $exportMarkdown,
   $importMarkdown,
   $insertPlainText,
   PROMPT_NODES,
   restoreSnapshot,
   snapshot,
} from "../prompt/promptMarkdown";
import { $isPrRefNode } from "../prRefs/PrRefNode";
import { $unchip } from "../prRefs/promptPrRefs";
import { $isLinkChipNode } from "./LinkChipNode";
import { linkChips, registerLinkChips } from "./promptLinks";

const newEditor = () =>
   createHeadlessEditor({
      nodes: PROMPT_NODES,
      onError: (e) => {
         throw e;
      },
   });
const run = (ed: LexicalEditor, fn: () => void) => ed.update(fn, { discrete: true });
const mdOf = (ed: LexicalEditor) => ed.getEditorState().read($exportMarkdown);
/** Block contents: text as is, link chips as `<url>`, PR chips as `[typed]`. */
const shape = (ed: LexicalEditor) =>
   ed.getEditorState().read(() =>
      ($getRoot().getChildren() as ElementNode[]).map((b) =>
         b
            .getChildren()
            .map((n) =>
               $isLinkChipNode(n)
                  ? `<${n.getURL()}>`
                  : $isPrRefNode(n)
                    ? `[${n.getTyped()}]`
                    : n.getTextContent(),
            )
            .join(""),
      ),
   );
const imported = (md: string) => {
   const ed = newEditor();
   run(ed, () => $importMarkdown(md));
   return ed;
};

const URL = "https://www.example.com/docs/a_b?q=1#top";
const PR = "https://github.com/acme/widgets/pull/28/commits/4459fa2c0ffee";

describe("LinkChipNode in Markdown", () => {
   it("import turns a bare URL into a chip; export gives the exact URL back", () => {
      const md = `see ${URL}, and (https://x.dev/a).`;
      const ed = imported(md);
      expect(shape(ed)).toEqual([`see <${URL}>, and (<https://x.dev/a>).`]);
      expect(mdOf(ed)).toBe(md);
      expect(ed.getEditorState().read(() => $getRoot().getTextContent())).toBe(md);
   });
   it("a PR URL is a PR chip that exports its exact URL; not a link chip", () => {
      const ed = imported(`fix ${PR} now`);
      expect(shape(ed)).toEqual([`fix [${PR}] now`]);
      expect(mdOf(ed)).toBe(`fix ${PR} now`);
   });
   it("never in code or a named link; other URLs in the line still chip", () => {
      const md =
         "`https://a.dev` [docs](https://b.dev) [https://c.dev](https://c.dev) https://d.dev";
      const ed = imported(md);
      expect(shape(ed)).toEqual(["https://a.dev docs https://c.dev <https://d.dev>"]);
      expect(mdOf(ed)).toBe(md);
      expect(
         imported("```\nhttps://a.dev\n```")
            .getEditorState()
            .read(() => $getRoot().getTextContent()),
      ).toBe("https://a.dev");
   });
   it("snapshot round trip keeps the chip", () => {
      const ed = imported(`see ${URL}`);
      const snap = snapshot(ed);
      run(ed, () => void $getRoot().clear().append($createParagraphNode()));
      expect(restoreSnapshot(ed, snap)).toBe(true);
      expect(shape(ed)).toEqual([`see <${URL}>`]);
   });
   it("Backspace after the chip turns it back into its URL", () => {
      const ed = imported(`see ${URL}`);
      run(ed, () => {
         ($getRoot().getFirstChildOrThrow() as ParagraphNode).select(2, 2);
         $unchip("backward");
      });
      expect(shape(ed)).toEqual([`see ${URL}`]);
   });
});

describe("linkChips", () => {
   const t = "see https://a.dev/x and https://b.dev";
   it("typed: URLs whose boundary was just typed", () => {
      const typed = `${t.slice(0, 19)} `;
      expect(linkChips(typed, 19, 20).map((m) => m.url)).toEqual(["https://a.dev/x"]);
      expect(linkChips(typed, 20, 20)).toEqual([]);
      expect(linkChips("https://a.dev/x", 14, 15)).toEqual([]);
      expect(linkChips("https://a.dev.", 13, 14)).toEqual([]);
      expect(linkChips("https://a.dev?", 13, 14)).toEqual([]);
      expect(linkChips("https://a.dev. ", 14, 15).map((m) => m.url)).toEqual(["https://a.dev"]);
   });
   it("pasted: URLs wholly in the paste that end at the caret or a boundary", () => {
      expect(linkChips(t, 4, t.length, { paste: true }).map((m) => m.url)).toEqual([
         "https://a.dev/x",
         "https://b.dev",
      ]);
      expect(linkChips(t, 6, t.length, { paste: true }).map((m) => m.url)).toEqual([
         "https://b.dev",
      ]);
   });
   it("skips what `skip` says (PR URLs)", () => {
      expect(linkChips(`${PR} `, 0, PR.length + 1, { skip: () => true })).toEqual([]);
   });
});

describe("auto-chip", () => {
   const setup = (text: string, skipPr = true) => {
      const ed = newEditor();
      registerRichText(ed);
      registerLinkChips(ed, () => skipPr);
      run(ed, () => {
         const t = $createTextNode(text);
         $getRoot().append($createParagraphNode().append(t));
         t.selectEnd();
      });
      const type = (c: string, paste = false) =>
         run(ed, () => {
            if (paste) $addUpdateTag(PASTE_TAG);
            $getSelection()!.insertText(c);
         });
      return { ed, type };
   };
   /** The chip update runs after the update that triggered it. */
   const flush = () => new Promise((r) => setTimeout(r));
   const caret = (ed: LexicalEditor) =>
      ed.getEditorState().read(() => {
         const s = $getSelection();
         return $isRangeSelection(s)
            ? [s.anchor.getNode().getTextContent(), s.anchor.offset]
            : null;
      });

   it("typing a space after a URL chips it; the caret stays after the space", async () => {
      const { ed, type } = setup("see https://x.dev/a");
      type(" ");
      await flush();
      expect(shape(ed)).toEqual(["see <https://x.dev/a> "]);
      expect(caret(ed)).toEqual([" ", 1]);
      expect(mdOf(ed)).toBe("see https://x.dev/a ");
   });
   /** Types `s` one character per update, letting each chip update run in between, as a user does. */
   const typeSlowly = async (type: (c: string) => void, s: string) => {
      for (const c of s) {
         type(c);
         await flush();
      }
   };
   it("a URL typed one character at a time chips only at whitespace or a closing bracket", async () => {
      const cases: [string, string][] = [
         ["see https://example.com/a?b=1 ", "see <https://example.com/a?b=1> "],
         ["https://host:8080/x ", "<https://host:8080/x> "],
         ["https://example.com. ", "<https://example.com>. "],
         ["(https://x.dev/a?), ok", "(<https://x.dev/a>?), ok"],
         ["https://x.dev/a?!\tb", "<https://x.dev/a>?!\tb"],
      ];
      for (const [typed, want] of cases) {
         const { ed, type } = setup("");
         await typeSlowly(type, typed);
         expect(shape(ed)).toEqual([want]);
         expect(mdOf(ed)).toBe(typed);
      }
   });
   it("a typed URL ending in punctuation stays text until whitespace follows", async () => {
      const { ed, type } = setup("");
      await typeSlowly(type, "https://example.com.");
      expect(shape(ed)).toEqual(["https://example.com."]);
   });
   it("Enter after a URL's trailing punctuation chips the URL", async () => {
      const { ed } = setup("see https://x.dev/a.");
      await flush();
      expect(shape(ed)).toEqual(["see https://x.dev/a."]);
      run(ed, () => void ed.dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined));
      await flush();
      expect(shape(ed)).toEqual(["see <https://x.dev/a>.", ""]);
   });
   it("typing inside a URL or with no boundary does nothing", async () => {
      const { ed, type } = setup("see https://x.dev/a");
      type("b");
      await flush();
      expect(shape(ed)).toEqual(["see https://x.dev/ab"]);
   });
   it("a pasted URL chips at once", async () => {
      const { ed, type } = setup("see ");
      type("https://x.dev/a?b=1", true);
      await flush();
      expect(shape(ed)).toEqual(["see <https://x.dev/a?b=1>"]);
   });
   it("a multi-line paste chips the URLs on every line, not text after the caret", async () => {
      const { ed } = setup("see  https://old.dev");
      run(ed, () => void $getRoot().getAllTextNodes()[0]!.select(4, 4));
      run(ed, () => {
         $addUpdateTag(PASTE_TAG);
         $insertPlainText(`https://a.dev/x\nx https://b.dev y, ${PR}\n\nhttps://c.dev`);
      });
      await flush();
      expect(shape(ed)).toEqual([
         "see <https://a.dev/x>",
         `x <https://b.dev> y, ${PR}`,
         "",
         "<https://c.dev> https://old.dev",
      ]);
      expect(mdOf(ed)).toBe(
         `see https://a.dev/x\nx https://b.dev y, ${PR}\n\nhttps://c.dev https://old.dev`,
      );
   });
   it("a multi-line paste into code chips nothing", async () => {
      const ed = newEditor();
      registerRichText(ed);
      registerLinkChips(ed, () => true);
      run(ed, () => {
         const t = $createTextNode("x");
         $getRoot().append($createCodeNode().append(t));
         t.selectEnd();
      });
      run(ed, () => {
         $addUpdateTag(PASTE_TAG);
         $insertPlainText("\nhttps://a.dev\nhttps://b.dev");
      });
      await flush();
      expect(ed.getEditorState().read(() => $getRoot().getTextContent())).toBe(
         "x\nhttps://a.dev\nhttps://b.dev",
      );
      expect(shape(ed).join("")).not.toContain("<");
   });
   it("a PR URL is left to the PR chips while they work, else it is a link chip", async () => {
      const a = setup("");
      a.type(PR, true);
      const b = setup("", false);
      b.type(PR, true);
      await flush();
      expect(shape(a.ed)).toEqual([PR]);
      expect(shape(b.ed)).toEqual([`<${PR}>`]);
   });
   it("Enter (a new paragraph or list item) right after a URL chips it", async () => {
      const { ed } = setup("see https://x.dev/a");
      run(ed, () => void ed.dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined));
      await flush();
      expect(shape(ed)).toEqual(["see <https://x.dev/a>", ""]);
      const list = newEditor();
      registerRichText(list);
      registerLinkChips(list, () => true);
      run(list, () => {
         const t = $createTextNode("https://x.dev/b");
         $getRoot().append($createListNode("bullet").append($createListItemNode().append(t)));
         t.selectEnd();
      });
      run(list, () => void list.dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined));
      await flush();
      expect(mdOf(list)).toBe("- https://x.dev/b\n- ");
      expect(list.getEditorState().read(() => $getRoot().getAllTextNodes().length)).toBe(0);
   });
   it("undo never chips", async () => {
      const { ed } = setup("see https://x.dev/a");
      run(ed, () => {
         $addUpdateTag("historic");
         $getSelection()!.insertText(" ");
      });
      await flush();
      expect(shape(ed)).toEqual(["see https://x.dev/a "]);
   });
});
