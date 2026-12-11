import { findIssueRefs, issueKeyOfUrl } from "@harness/api";

type Node = {
   type: string;
   tagName?: string;
   value?: string;
   properties?: Record<string, unknown>;
   children?: Node[];
};

/** Where refs stay text: code, links (their text is the link's), headings. As `rehypePrRefs`. */
const SKIP = new Set(["pre", "code", "a", "h1", "h2", "h3", "h4", "h5", "h6"]);

/** `url`: the ref is a Linear URL; the chip links there. */
const chip = (key: string, raw: string, url?: string): Node => ({
   type: "element",
   tagName: "span",
   properties: { dataIssueRef: key, dataRaw: raw, ...(url ? { dataUrl: url } : {}) },
   children: [{ type: "text", value: raw }],
});

/** Text with its issue refs split out as chips; null when it has none. */
function split(text: string, prefixes: readonly string[]): Node[] | null {
   const out: Node[] = [];
   let at = 0;
   for (const m of findIssueRefs(text, prefixes)) {
      if (m.start > at) out.push({ type: "text", value: text.slice(at, m.start) });
      out.push(chip(m.key, text.slice(m.start, m.end), m.url));
      at = m.end;
   }
   if (!out.length) return null;
   if (at < text.length) out.push({ type: "text", value: text.slice(at) });
   return out;
}

/**
 * Rehype plugin: Linear issue refs in text become `<span data-issue-ref="HAR-12" data-raw [data-url]>` (rendered as
 * `IssueChip`): Linear URLs always, bare keys only for `prefixes`. A link to an issue whose text is its URL or its key
 * (an autolink, `[HAR-12](…)`) becomes one too; other named links stay links. Not in code, links or headings. Runs
 * before `rehypePrRefs` and `rehypeInlineCode`.
 */
export function rehypeIssueRefs({ prefixes = [] }: { prefixes?: readonly string[] } = {}) {
   return (tree: Node) => {
      const walk = (node: Node) => {
         const kids = node.children;
         if (!kids) return;
         node.children = kids.flatMap((c): Node | Node[] => {
            if (c.type === "text") return split(c.value!, prefixes) ?? c;
            if (c.type !== "element") return c;
            if (c.tagName === "a") {
               const href = typeof c.properties?.href === "string" ? c.properties.href : "";
               const key = issueKeyOfUrl(href);
               const text =
                  c.children?.length === 1 && c.children[0]!.type === "text"
                     ? c.children[0]!.value!
                     : null;
               if (key && text !== null && (text === href || text.trim().toUpperCase() === key))
                  return chip(key, text, href);
               return c;
            }
            if (!SKIP.has(c.tagName!)) walk(c);
            return c;
         });
      };
      walk(tree);
   };
}
