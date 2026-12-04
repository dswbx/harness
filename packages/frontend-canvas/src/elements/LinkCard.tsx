import { cn } from "@harness/ui";
import { Link2, LoaderCircle } from "lucide-react";
import { type ReactNode, useState } from "react";
import { chipIcon, chipText, linkHost, linkLabel, showsAsChip } from "../doc/link";
import type { LinkElement } from "../doc/schema";
import { IconGlyph } from "./IconGlyph";
import { isIconName, useIconLib } from "./iconLib";

/** The page's icon; the link icon when there is none or it does not load (offline). */
function Favicon({ src, className = "size-3.5" }: { src?: string; className?: string }) {
   const [failed, setFailed] = useState<string | null>(null);
   if (!src || failed === src) return <Link2 className={cn(className, "shrink-0")} />;
   return (
      <img
         src={src}
         alt=""
         draggable={false}
         referrerPolicy="no-referrer"
         onError={() => setFailed(src)}
         className={cn(className, "shrink-0 rounded-sm object-contain")}
      />
   );
}

/** The chip's icon (`chipIcon`): a Lucide icon in the text's color, the page's icon, the link icon or none. */
export function ChipIconView({ el, favicon }: { el: LinkElement; favicon: boolean }) {
   // Rendered again once the library loads, so a Lucide name is checked.
   useIconLib();
   const icon = chipIcon(el, favicon, isIconName);
   switch (icon.kind) {
      case "none":
         return null;
      case "lucide":
         return (
            <span className="flex size-4 shrink-0 items-center justify-center">
               <IconGlyph name={icon.name} size={16} color="currentColor" stroke={2} />
            </span>
         );
      case "favicon":
         return <Favicon src={icon.src} className="size-4" />;
      default:
         return <Link2 className="size-4 shrink-0 text-muted-foreground" />;
   }
}

/**
 * A `link` element's look, on the board and in `canvas_view`. A chip (`display` "link", or a page
 * that could not be read): an icon and `host/path`. A card: the preview image on top (`image`:
 * a data URL or the web URL), the title and description (2 lines each) and the site with its icon.
 * `loading`: the page is being read. `favicon`: show the page's icon (not in `canvas_view`, which
 * draws no web images). The chip shows its `label` and `icon` when set (a card keeps them unused);
 * `editor` replaces the chip's text (its text field while it is edited).
 */
export function LinkCard({
   el,
   image,
   loading = false,
   favicon = true,
   editor,
}: {
   el: LinkElement;
   image?: string;
   loading?: boolean;
   favicon?: boolean;
   editor?: ReactNode;
}) {
   const p = el.preview;
   const [imageFailed, setImageFailed] = useState<string | null>(null);
   if (showsAsChip(el))
      return (
         <div className="flex h-full w-full items-center gap-2 overflow-hidden rounded-lg border border-border bg-card px-3 text-card-foreground shadow-sm">
            <ChipIconView el={el} favicon={favicon} />
            {editor ?? <span className="min-w-0 flex-1 truncate text-sm">{chipText(el)}</span>}
         </div>
      );
   const shownImage = image && imageFailed !== image ? image : undefined;
   const site = p?.siteName || linkHost(el.url);
   return (
      <div className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-sm">
         {shownImage ? (
            <img
               src={shownImage}
               alt=""
               draggable={false}
               referrerPolicy="no-referrer"
               onError={() => setImageFailed(shownImage)}
               className="pointer-events-none block min-h-0 w-full flex-1 border-b border-border object-cover select-none"
            />
         ) : (
            loading && (
               <div className="min-h-0 flex-1 animate-pulse border-b border-border bg-muted" />
            )
         )}
         <div
            className={cn(
               "flex shrink-0 flex-col gap-1 px-3 pt-2.5 pb-2",
               !shownImage && !loading && "min-h-0 flex-1",
            )}
         >
            <div
               className={cn(
                  "line-clamp-2 text-sm leading-snug font-medium break-words",
                  !p?.title && "text-muted-foreground",
               )}
            >
               {p?.title || linkLabel(el.url)}
            </div>
            {p?.description && (
               <div className="line-clamp-2 text-xs leading-snug break-words text-muted-foreground">
                  {p.description}
               </div>
            )}
            <div className="mt-auto flex min-w-0 items-center gap-1.5 pt-1 text-xs text-muted-foreground">
               {loading ? (
                  <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
               ) : (
                  <Favicon src={favicon ? p?.favicon : undefined} />
               )}
               <span className="truncate">{loading ? "Loading preview…" : site}</span>
            </div>
         </div>
      </div>
   );
}
