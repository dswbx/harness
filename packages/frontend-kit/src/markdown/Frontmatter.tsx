import { Collapsible, CollapsibleContent, CollapsibleTrigger, cn } from "@harness/ui";
import { Check, ChevronRight } from "lucide-react";
import type { FrontmatterField } from "./splitFrontmatter";

const CHIP = "rounded-[5px] bg-foreground/8 px-2 py-0.5 font-mono text-xs whitespace-nowrap";

const short = (v: FrontmatterField["value"]) => (Array.isArray(v) ? v.join(", ") : String(v));

/** A value by its type: a list as pills, a boolean as a badge, text as text. */
function Value({ value }: { value: FrontmatterField["value"] }) {
   if (Array.isArray(value))
      return (
         <div className="flex flex-wrap gap-1.5">
            {value.map((item, i) => (
               // biome-ignore lint/suspicious/noArrayIndexKey: items may repeat; the order is fixed
               <span key={i} className="rounded-full border px-2.5 py-0.5 font-mono text-xs">
                  {item}
               </span>
            ))}
         </div>
      );
   if (typeof value === "boolean")
      return (
         <span className={cn(CHIP, "inline-flex items-center gap-1.5")}>
            {value && <Check className="size-3" aria-hidden />}
            {String(value)}
         </span>
      );
   return <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</div>;
}

/** A Markdown file's frontmatter: one closed row of `key: value` chips, opens to a table of every key. */
export function Frontmatter({ fields }: { fields: FrontmatterField[] }) {
   return (
      <Collapsible
         data-not-typeset
         className="group/fm mb-(--typeset-flow) min-w-[min(20rem,100%)] overflow-hidden rounded-lg border bg-muted/30 text-sm"
      >
         <CollapsibleTrigger className="flex min-h-9 w-full cursor-pointer items-center gap-2.5 px-3 py-1.5 text-left text-muted-foreground select-none hover:text-foreground">
            <ChevronRight
               className="size-3.5 shrink-0 transition-transform group-data-[state=open]/fm:rotate-90"
               aria-hidden
            />
            <span className="shrink-0">Frontmatter</span>
            <span className="flex min-w-0 gap-1.5 overflow-hidden group-data-[state=open]/fm:hidden">
               {fields.map((f) => (
                  <span key={f.key} className={cn(CHIP, "max-w-56 shrink-0 truncate")}>
                     {f.key}: {short(f.value)}
                  </span>
               ))}
            </span>
         </CollapsibleTrigger>
         <CollapsibleContent>
            <dl className="m-0 grid grid-cols-[minmax(6rem,max-content)_minmax(0,1fr)] border-t select-text">
               {fields.map((f) => (
                  <div
                     key={f.key}
                     className="col-span-2 grid grid-cols-subgrid border-b last:border-b-0"
                  >
                     <dt className="px-3 py-2 font-mono text-xs leading-5 text-muted-foreground">
                        {f.key}
                     </dt>
                     <dd className="m-0 px-3 py-2">
                        <Value value={f.value} />
                     </dd>
                  </div>
               ))}
            </dl>
         </CollapsibleContent>
      </Collapsible>
   );
}
