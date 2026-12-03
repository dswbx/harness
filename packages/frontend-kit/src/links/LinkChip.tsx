import { openExternalUrl, shortUrl } from "@harness/api";
import { cn, Tooltip } from "@harness/ui";
import { Link2 } from "lucide-react";
import { chipClick, chipIcon, chipLook } from "../prRefs/prChip";

/**
 * A bare URL as a small chip: link icon + `host/path?query` (`shortUrl`), cut with an ellipsis when long, the full URL
 * in a tooltip. Looks like the PR chip. In messages a link that opens in a new tab. In the prompt (`prompt`) a plain
 * span: `active` (caret next to it) shows the hover bg, a click puts the caret on the clicked side (`onCaret`) and
 * Cmd/Ctrl+click opens the URL.
 */
/** Tooltip box for a full URL: a URL has no spaces, so it wraps at any character, inside a capped width. */
const URL_TIP = "max-w-sm [overflow-wrap:anywhere]";

export function LinkChip({
   url,
   prompt,
}: {
   url: string;
   prompt?: { active: boolean; onCaret?: (side: "before" | "after") => void };
}) {
   const cls = cn(
      "inline-block max-w-[min(100%,24rem)] truncate align-bottom",
      chipLook(!!prompt),
      "hover:bg-zinc-500/20 focus-visible:bg-zinc-500/20",
      prompt?.active && "bg-zinc-500/20",
   );
   const body = (
      <>
         <Link2 strokeWidth={2.2} className={cn(chipIcon, "text-muted-foreground")} aria-hidden />
         {shortUrl(url)}
      </>
   );
   if (prompt)
      return (
         <Tooltip content={url} className={URL_TIP}>
            <span
               className={cls}
               data-link-chip
               onClick={(e) => {
                  if (chipClick(e) === "open") return openExternalUrl(url);
                  const r = e.currentTarget.getBoundingClientRect();
                  prompt.onCaret?.(e.clientX < r.left + r.width / 2 ? "before" : "after");
               }}
            >
               {body}
            </span>
         </Tooltip>
      );
   return (
      <Tooltip content={url} className={URL_TIP}>
         <a
            href={url}
            target="_blank"
            rel="noreferrer"
            data-not-typeset
            data-link-chip
            className={cls}
         >
            {body}
         </a>
      </Tooltip>
   );
}
