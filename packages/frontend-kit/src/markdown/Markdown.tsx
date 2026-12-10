import {
   type ComponentProps,
   createContext,
   lazy,
   memo,
   Suspense,
   useContext,
   useMemo,
} from "react";
import ReactMarkdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { fileName, markdownTableRows, tableFormats } from "../artifacts/exportFormats";
import { markdownTitle } from "../artifacts/markdownArtifacts";
import { FileRefLink, useFileRefs } from "../files/FileRef";
import { rehypeFileRefs } from "../files/fileRefs";
import { IssueChip, useIssueRefs } from "../issueRefs/issueRefs";
import { rehypeIssueRefs } from "../issueRefs/rehypeIssueRefs";
import { LinkChip } from "../links/LinkChip";
import { PrChip, usePrRefs } from "../prRefs/prRefs";
import { rehypePrRefs } from "../prRefs/rehypePrRefs";
import { AnsiText } from "./AnsiText";
import { CodeBlock } from "./CodeBlock";
import { Expandable } from "./Expandable";
import { Frontmatter } from "./Frontmatter";
import { rehypeInlineCode, useGuessInlineCode } from "./inlineCode";
import { rehypeHighlightBlocks } from "./rehypeHighlight";
import { splitFrontmatter } from "./splitFrontmatter";

/** mermaid is large: loaded with the first diagram. */
const Mermaid = lazy(() => import("./Mermaid").then((m) => ({ default: m.Mermaid })));

type Hast = {
   type: string;
   value?: string;
   tagName?: string;
   properties?: {
      className?: unknown;
      dataPrRef?: unknown;
      dataIssueRef?: unknown;
      dataRaw?: unknown;
      dataUrl?: unknown;
      dataFileRef?: unknown;
   };
   children?: Hast[];
};
const textOf = (n: Hast): string => n.value ?? (n.children ?? []).map(textOf).join("");
/** A web link whose only content is its own URL as text (`https://x.dev`, `<https://x.dev>`). */
const isBareUrl = (n: Hast | undefined, href: string | undefined) =>
   !!href &&
   /^https?:\/\//i.test(href) &&
   n?.children?.length === 1 &&
   n.children[0]!.type === "text" &&
   n.children[0]!.value === href;

/** ```mermaid fences become diagrams and ```ansi fences terminal output; other code gets a frame (`CodeBlock`). */
type Components = import("react-markdown").Components;
type PreProps = import("react-markdown").ExtraProps & ComponentProps<"pre">;

function Pre({ node, children, ...props }: PreProps) {
   const code = (node as Hast | undefined)?.children?.[0];
   const cls = Array.isArray(code?.properties?.className)
      ? (code.properties.className as string[])
      : [];
   if (code && cls.includes("language-mermaid")) {
      return (
         <div className="chat-wide" data-artifact="diagram">
            <Suspense fallback={<div className="h-24 animate-pulse rounded-md bg-muted" />}>
               <MermaidInMarkdown source={textOf(code).replace(/\n$/, "")} />
            </Suspense>
         </div>
      );
   }
   if (code && cls.includes("language-ansi")) {
      return (
         <pre {...props} className="chat-wide">
            <code>
               <AnsiText text={textOf(code).replace(/\n$/, "")} />
            </code>
         </pre>
      );
   }
   const lang = cls.find((c) => c.startsWith("language-"))?.slice(9) ?? null;
   return (
      <CodeBlock lang={lang} text={code ? textOf(code).replace(/\n$/, "") : ""}>
         {children}
      </CodeBlock>
   );
}

/** The Markdown being rendered: a table's downloads use its source. `title`: names what it shows, when given. */
const MarkdownText = createContext<{ text: string; title?: string; streaming?: boolean }>({
   text: "",
});

/** The artifact title of a diagram or table here, which names its downloads. */
function useArtifactTitle(kind: "diagram" | "table", source: string) {
   const { text, title } = useContext(MarkdownText);
   return useMemo(() => title ?? markdownTitle(text, kind, source), [title, text, kind, source]);
}

function MermaidInMarkdown({ source }: { source: string }) {
   const { streaming } = useContext(MarkdownText);
   return <Mermaid source={source} title={useArtifactTitle("diagram", source)} wait={streaming} />;
}

// Tables look like render_ui's Table (utilities beat typeset's component layer; cell content keeps typeset).
// break-word, not typeset's `anywhere`: columns keep whole words instead of splitting them.
function MarkdownTable({ node, ...props }: ComponentProps<"table"> & { node?: unknown }) {
   const { text } = useContext(MarkdownText);
   const at = (node as { position?: { start: { offset?: number }; end: { offset?: number } } })
      ?.position;
   const source = at ? text.slice(at.start.offset, at.end.offset) : "";
   const title = useArtifactTitle("table", source);
   const name = fileName(title ?? "table");
   const table = (
      <div className="overflow-x-auto rounded-md border">
         <table
            {...props}
            className="m-0 w-full max-w-none border-b-0 [overflow-wrap:break-word]"
         />
      </div>
   );
   return (
      <Expandable
         label="table"
         title={title}
         share={source ? `${source}\n` : undefined}
         className="chat-wide mt-(--typeset-flow)"
         data-artifact="table"
         expanded={
            <div className="typeset typeset-chat min-h-0 overflow-auto p-8 pt-12">{table}</div>
         }
         formats={(png) => [
            png(<div className="typeset typeset-chat">{table}</div>),
            ...tableFormats(name, markdownTableRows(source), source),
         ]}
      >
         {table}
      </Expandable>
   );
}

const components: Components = {
   pre: Pre,
   table: MarkdownTable,
   thead: ({ node: _, ...props }) => <thead {...props} className="bg-muted/50" />,
   th: ({ node: _, ...props }) => <th {...props} className="px-3 py-2 font-medium" />,
   td: ({ node: _, ...props }) => <td {...props} className="px-3 py-2" />,
   // Task list boxes: always controlled, so a box that becomes checked on re-render does not warn.
   input: ({ node: _, checked, ...props }) =>
      props.type === "checkbox" ? (
         <input {...props} checked={!!checked} readOnly />
      ) : (
         <input {...props} />
      ),
   // PR refs marked by `rehypePrRefs`, issue refs by `rehypeIssueRefs`.
   span({ node, ...props }) {
      const p = (node as Hast | undefined)?.properties;
      if (typeof p?.dataIssueRef === "string")
         return (
            <IssueChip
               issueKey={p.dataIssueRef}
               raw={String(p.dataRaw ?? "")}
               url={typeof p.dataUrl === "string" ? p.dataUrl : undefined}
            />
         );
      if (typeof p?.dataPrRef === "string")
         return (
            <PrChip
               refKey={p.dataPrRef}
               raw={String(p.dataRaw ?? "")}
               url={typeof p.dataUrl === "string" ? p.dataUrl : undefined}
            />
         );
      return <span {...props} />;
   },
   // File refs marked by `rehypeFileRefs` (a popover of the file's lines inside a Session's `FileRefProvider`).
   code({ node, ...props }) {
      const ref = (node as Hast | undefined)?.properties?.dataFileRef;
      if (typeof ref === "string")
         return (
            <FileRefLink refKey={ref}>
               <code {...props} />
            </FileRefLink>
         );
      return <code {...props} />;
   },
   a({ node, ...props }) {
      const ref = (node as Hast | undefined)?.properties?.dataFileRef;
      if (typeof ref === "string")
         return (
            <FileRefLink refKey={ref} fallback={<a {...props} />}>
               <span className="font-medium">{props.children}</span>
            </FileRefLink>
         );
      // A bare URL (autolink: its text is its href) is a link chip; PR and Linear URLs became chips before.
      if (isBareUrl(node as Hast | undefined, props.href)) return <LinkChip url={props.href!} />;
      // Web links open outside the app (a new tab; in Tauri the opener sends `_blank` to the browser).
      if (/^(https?:|mailto:)/i.test(props.href ?? ""))
         return <a {...props} target="_blank" rel="noreferrer" />;
      return <a {...props} />;
   },
};

/** Code blocks without the frame, for code that is framed already (`CodeFrame`). */
const plainCodeComponents: Components = {
   ...components,
   pre(props: PreProps) {
      const cls = (props.node as Hast | undefined)?.children?.[0]?.properties?.className;
      if (Array.isArray(cls) && cls.some((c) => c === "language-mermaid" || c === "language-ansi"))
         return <Pre {...props} />;
      const { node: _, ...rest } = props;
      return <pre {...rest} className="chat-wide" />;
   },
};

import { cn } from "@harness/ui";

type Plugins = NonNullable<import("react-markdown").Options["rehypePlugins"]>;
const block: Plugins[number] = [rehypeHighlightBlocks, { plainText: ["mermaid", "ansi"] }];
/** Code blocks with a language, and inline code (see `inlineCode.ts`; guessing per Settings), get highlight.js tokens,
 * colored by the shared code theme (`@harness/ui`). */
const inline = {
   guess: [rehypeInlineCode, { guess: true }],
   marked: [rehypeInlineCode, { guess: false }],
} satisfies Record<string, Plugins[number]>;

/**
 * Raw HTML for file-backed panels (ADR 0023): parsed, then cut down to the default sanitize schema
 * (GitHub's) plus `<details open>`/`<summary>`. No scripts, styles, frames or event handlers.
 */
const sanitizeSchema = {
   ...defaultSchema,
   tagNames: [...(defaultSchema.tagNames ?? []), "details", "summary"],
   attributes: {
      ...defaultSchema.attributes,
      details: [...(defaultSchema.attributes?.details ?? []), "open"],
   },
};
const rawHtml: Plugins = [rehypeRaw, [rehypeSanitize, sanitizeSchema]];

/** `breaks`: single newlines become line breaks (user prompts are typed that way). `plainCode`: code blocks without
 * their frame (language, wrap, copy). Memoized: its props are text and flags, and a parse costs time in proportion to
 * the text (a 200 KB panel file: about 100 ms), so a parent that re-renders on every Event must not re-parse it. */
export const Markdown = memo(function Markdown({
   children,
   className,
   breaks,
   plainCode,
   title,
   html,
   streaming,
}: {
   children: string;
   /** Allow raw HTML, sanitized (`sanitizeSchema`); otherwise raw HTML is dropped. */
   html?: boolean;
   /** What this shows, if not to be found from the text before it: names downloads. */
   title?: string;
   /** The text is still growing: a diagram waits (a partial fence would fail to draw). */
   streaming?: boolean;
   className?: string;
   breaks?: boolean;
   plainCode?: boolean;
}) {
   const guess = useGuessInlineCode();
   // PR refs become chips (inside a Session's `PrRefProvider`) before inline code turns into spans.
   const prCtx = usePrRefs()?.ctx;
   // Linear issue refs become chips inside an `IssueRefProvider` (URLs always, bare keys of the configured prefixes).
   const issuePrefixes = useIssueRefs()?.prefixes;
   // File refs are marked (inside a Session's `FileRefProvider`) before inline code is highlighted.
   const fileRefs = !!useFileRefs();
   const plugins = useMemo<Plugins>(
      () => [
         ...(html ? rawHtml : []),
         block,
         ...(issuePrefixes
            ? [[rehypeIssueRefs, { prefixes: issuePrefixes }] as Plugins[number]]
            : []),
         ...(prCtx ? [[rehypePrRefs, { ctx: prCtx }] as Plugins[number]] : []),
         ...(fileRefs ? [rehypeFileRefs] : []),
         inline[guess ? "guess" : "marked"],
      ],
      [guess, prCtx, issuePrefixes, fileRefs, html],
   );
   // A leading YAML frontmatter block shows as a closed row of its keys, not as a rule and a heading.
   const front = useMemo(() => splitFrontmatter(children), [children]);
   const text = front?.body ?? children;
   const context = useMemo(() => ({ text, title, streaming }), [text, title, streaming]);
   return (
      <div className={cn("typeset typeset-chat", className)}>
         <MarkdownText.Provider value={context}>
            {front && <Frontmatter fields={front.fields} />}
            <ReactMarkdown
               remarkPlugins={breaks ? [remarkGfm, remarkBreaks] : [remarkGfm]}
               rehypePlugins={plugins}
               components={plainCode ? plainCodeComponents : components}
            >
               {text}
            </ReactMarkdown>
         </MarkdownText.Provider>
      </div>
   );
});
