import { cn, Tooltip, useCopied } from "@harness/ui";
import { Check, Copy } from "lucide-react";
import type { ReactNode } from "react";
import { formatDuration, formatRelativeTime, fullMessageTime, useNow } from "../lib/time";

/**
 * Actions under a message. Shown while the message is hovered or keyboard focus is inside (parent
 * needs `group`). Not `focus-within`: a clicked copy button keeps focus and the footer stayed shown;
 * no opacity transition: WebKit left it painted after the hover ended, until the next re-render.
 * `hidden` (a message still streaming in) keeps its space so the layout doesn't shift when it ends.
 * `children`: extra actions after the time.
 */
export function MessageFooter({
   text,
   ts,
   durationMs,
   align = "start",
   hidden,
   children,
}: {
   text: string;
   ts: number;
   durationMs?: number;
   align?: "start" | "end";
   hidden?: boolean;
   children?: ReactNode;
}) {
   const [copied, copyText] = useCopied();
   const now = useNow();
   const copy = () => void copyText(text);

   return (
      <div
         className={cn(
            "mt-1 flex h-6 items-center gap-1 text-xs text-muted-foreground opacity-0 group-hover:opacity-100 has-focus-visible:opacity-100 has-data-open:opacity-100 has-data-[state=open]:opacity-100",
            align === "end" && "flex-row-reverse",
            hidden && "invisible",
         )}
         aria-hidden={hidden}
      >
         <button
            type="button"
            aria-label={copied ? "Copied" : "Copy message"}
            onClick={copy}
            className="grid size-6 place-items-center rounded hover:bg-accent hover:text-accent-foreground"
         >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
         </button>
         <Tooltip content={fullMessageTime(ts)} align={align}>
            <time dateTime={new Date(ts).toISOString()} className="px-1">
               {formatRelativeTime(ts, now)}
            </time>
         </Tooltip>
         {durationMs !== undefined && (
            <Tooltip content="Turn duration">
               <span className="-ml-1 pr-1 tabular-nums">· {formatDuration(durationMs)}</span>
            </Tooltip>
         )}
         {children}
      </div>
   );
}
