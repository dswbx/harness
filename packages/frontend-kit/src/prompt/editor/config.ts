import type { InitialConfigType } from "@lexical/react/LexicalComposer";
import { PROMPT_NODES } from "../promptMarkdown";
import { VoiceActionNode } from "./VoiceActionNode";
import { VoiceLiveNode } from "./VoiceLiveNode";

const theme: InitialConfigType["theme"] = {
   paragraph: "m-0",
   text: {
      bold: "font-semibold",
      italic: "italic",
      strikethrough: "line-through",
      code: "rounded bg-muted px-1 font-mono text-[0.9em]",
   },
   code: "code-colors my-1 block [tab-size:4] overflow-x-auto whitespace-pre rounded-md border bg-background/60 p-2 font-mono text-xs data-[language]:before:mb-1 data-[language]:before:block data-[language]:before:select-none data-[language]:before:text-[0.65rem] data-[language]:before:text-muted-foreground data-[language]:before:content-[attr(data-language)]",
   // Preflight sets `list-style: none` on ul/ol; markers come from these. Nested lists sit in a wrapper li (`nested.listitem`)
   // whose own marker is hidden; the inner list shows its depth's marker.
   list: {
      ul: "pl-5",
      ol: "list-decimal pl-5",
      ulDepth: ["list-disc", "list-[circle]", "list-[square]"],
      listitem: "my-0.5",
      nested: { listitem: "list-none" },
   },
   // A code token's highlight type is already its highlight.js classes (see promptCodeHighlight.ts).
   codeHighlight: new Proxy<Record<string, string>>({}, { get: (_, type) => type }),
   link: "text-primary underline underline-offset-2",
   quote: "my-1 border-l-2 pl-3 text-muted-foreground",
   // Notes only (`headings`): sizes and weights as the rendered Markdown (typeset.css).
   heading: {
      h1: "mt-3 mb-1 text-[1.75em] leading-[1.3] font-semibold first:mt-0",
      h2: "mt-3 mb-1 text-[1.25em] leading-[1.4] font-semibold first:mt-0",
      h3: "mt-2 mb-1 text-[1.125em] leading-[1.45] font-semibold first:mt-0",
      h4: "mt-2 mb-1 font-semibold first:mt-0",
      h5: "mt-2 mb-1 text-[0.875em] font-medium text-muted-foreground first:mt-0",
      h6: "mt-2 mb-1 text-[0.8125em] font-medium uppercase tracking-[0.08em] text-muted-foreground first:mt-0",
   },
};

export const config: InitialConfigType = {
   namespace: "prompt",
   theme,
   nodes: [...PROMPT_NODES, VoiceLiveNode, VoiceActionNode],
   onError: (e) => {
      throw e;
   },
};
