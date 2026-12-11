import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { expect, it } from "vitest";
import { rehypeIssueRefs } from "./rehypeIssueRefs";

type Node = {
   type: string;
   tagName?: string;
   value?: string;
   properties?: Record<string, unknown>;
   children?: Node[];
};

const URL = "https://linear.app/acme/issue/ACM-7/fix-the-widget";

/** The chips (`key raw [url]`) in the rendered Markdown. */
function chips(md: string, prefixes: string[] = ["ACM"]) {
   const p = unified().use(remarkParse).use(remarkGfm).use(remarkRehype).use(rehypeIssueRefs, {
      prefixes,
   });
   const tree = p.runSync(p.parse(md)) as Node;
   const out: string[] = [];
   const walk = (n: Node) => {
      const q = n.properties;
      if (q?.dataIssueRef)
         out.push([q.dataIssueRef, q.dataRaw, q.dataUrl].filter(Boolean).join(" "));
      n.children?.forEach(walk);
   };
   walk(tree);
   return out;
}

it("bare keys of the configured prefixes only", () => {
   expect(chips("see ACM-12 and OPS-3, also acm-4")).toEqual(["ACM-12 ACM-12"]);
   expect(chips("see ACM-12", [])).toEqual([]);
});

it("a bare Linear URL (autolink) is a chip for any prefix", () => {
   expect(chips(`see ${URL} now`, [])).toEqual([`ACM-7 ${URL} ${URL}`]);
});

it("a link whose text is the issue's key or URL is a chip; other named links stay links", () => {
   expect(chips(`[ACM-7](${URL}) and [the widget](${URL})`)).toEqual([`ACM-7 ACM-7 ${URL}`]);
});

it("never in code, code blocks or headings", () => {
   expect(chips("`ACM-1`\n\n```\nACM-2\n```\n\n# ACM-3\n\n> ACM-4")).toEqual(["ACM-4 ACM-4"]);
});
