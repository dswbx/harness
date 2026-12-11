import { issueKeyOfUrl, type TaskUpstream, upstreamId, webLink } from "@harness/api";
import { IssueChip, useIssueRefs } from "@harness/frontend-kit/issueRefs";
import { FIELD_CHIP } from "@harness/frontend-kit/tasks";
import {
   Button,
   cn,
   Input,
   noAutocorrect,
   Popover,
   PopoverContent,
   PopoverTrigger,
} from "@harness/ui";
import { Link2, Pencil } from "lucide-react";
import { useState } from "react";

const host = (url: string) => {
   try {
      return new URL(url).hostname.replace(/^www\./, "");
   } catch {
      return null;
   }
};

/** What a link shows as: its tracker id (`HAR-42`, `#12`), else its label, else its host. */
export const upstreamText = (u: TaskUpstream) =>
   upstreamId(u.url) ?? (u.label || host(u.url) || u.url);

/** The task's item in another tracker: a link chip (a Linear issue: its issue chip, with its popover), edited (URL
 * and label) in a popover. */
export function UpstreamField({
   upstream,
   onChange,
}: {
   upstream: TaskUpstream | null;
   onChange: (upstream: TaskUpstream | null) => void;
}) {
   const [open, setOpen] = useState(false);
   const [url, setUrl] = useState("");
   const [label, setLabel] = useState("");
   const [bad, setBad] = useState(false);
   const edit = (o: boolean) => {
      if (o) {
         setUrl(upstream?.url ?? "");
         setLabel(upstream?.label ?? "");
         setBad(false);
      }
      setOpen(o);
   };
   const save = () => {
      if (!url.trim()) {
         setOpen(false);
         return upstream && onChange(null);
      }
      // Without a scheme `https://` is added; other schemes are refused (the core takes only web links).
      const u = webLink(url);
      if (!u) return setBad(true);
      setOpen(false);
      if (u === upstream?.url && (label.trim() || null) === (upstream.label || null)) return;
      onChange({ url: u, label: label.trim() || null });
   };
   const issue = upstream ? issueKeyOfUrl(upstream.url) : null;
   // Linear not connected: the chip would show only the key, so show the link with its label.
   const connected = !!useIssueRefs()?.connected;
   const label2 = issue && !connected ? upstream?.label?.trim() : null;
   const link = upstream && (
      <a
         href={upstream.url}
         target="_blank"
         rel="noreferrer"
         className={cn(FIELD_CHIP, "text-sky-600 dark:text-sky-400")}
         title={upstream.url}
      >
         <Link2 className="size-3" />
         <span className="truncate">{upstreamText(upstream)}</span>
         {label2 && <span className="truncate text-muted-foreground">{label2}</span>}
      </a>
   );
   return (
      <div className="flex min-w-0 items-center gap-1.5">
         {upstream && issue && connected ? (
            <span className="min-w-0 text-[13px]">
               <IssueChip issueKey={issue} url={upstream.url} fallback={link} />
            </span>
         ) : (
            link
         )}
         {upstream && !issue && host(upstream.url) && (
            <span className="truncate text-xs text-muted-foreground">{host(upstream.url)}</span>
         )}
         <Popover open={open} onOpenChange={edit}>
            <PopoverTrigger
               className={
                  upstream
                     ? "grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                     : cn(FIELD_CHIP, "text-muted-foreground")
               }
               aria-label={upstream ? "Edit link" : "Add link"}
            >
               {upstream ? (
                  <Pencil className="size-3" />
               ) : (
                  <>
                     <Link2 className="size-3" />
                     Add link
                  </>
               )}
            </PopoverTrigger>
            <PopoverContent className="w-72 p-2">
               <form
                  className="flex flex-col gap-2"
                  onSubmit={(e) => {
                     e.preventDefault();
                     save();
                  }}
               >
                  <Input
                     {...noAutocorrect}
                     autoFocus
                     aria-label="Link"
                     placeholder="https://linear.app/…"
                     value={url}
                     onChange={(e) => {
                        setUrl(e.target.value);
                        setBad(false);
                     }}
                     aria-invalid={bad}
                     className="h-8"
                  />
                  {bad && (
                     <p className="px-1 text-xs text-destructive">
                        Use a web link that starts with https://
                     </p>
                  )}
                  <Input
                     {...noAutocorrect}
                     aria-label="Label"
                     placeholder="Label (optional)"
                     value={label}
                     onChange={(e) => setLabel(e.target.value)}
                     className="h-8"
                  />
                  <div className="flex justify-end gap-1.5">
                     {upstream && (
                        <Button
                           type="button"
                           variant="ghost"
                           size="sm"
                           className="mr-auto"
                           onClick={() => {
                              setOpen(false);
                              onChange(null);
                           }}
                        >
                           Remove
                        </Button>
                     )}
                     <Button type="submit" size="sm">
                        Save
                     </Button>
                  </div>
               </form>
            </PopoverContent>
         </Popover>
      </div>
   );
}
