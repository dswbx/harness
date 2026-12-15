import { isLinearUrl } from "@harness/api";
import { useIssueRefs } from "@harness/frontend-kit/issueRefs";
import {
   Button,
   Checkbox,
   cn,
   Input,
   Popover,
   PopoverContent,
   PopoverTrigger,
   Portal,
   ToggleGroup,
   ToggleGroupItem,
   Tooltip,
   useCopied,
} from "@harness/ui";
import { useInternalNode, useReactFlow, useViewport } from "@xyflow/react";
import {
   Check,
   ChevronDown,
   Copy,
   ExternalLink,
   Link2,
   PanelTop,
   Pencil,
   RefreshCw,
   Type,
} from "lucide-react";
import { type FormEvent, memo, useCallback, useEffect, useRef, useState } from "react";
import type { Board } from "../board/board";
import { PANEL } from "../board/chrome";
import { useUi } from "../board/uiState";
import { useDocSelect } from "../board/useDocSelect";
import { iconChoice, showsAsChip } from "../doc/link";
import { type CanvasDoc, LINK_ICON_FAVICON, LINK_ICON_NONE, type LinkElement } from "../doc/schema";
import { ChipIconView } from "../elements/LinkCard";
import { IconPicker } from "./IconPicker";

const BUTTON = "h-8 rounded-lg px-2 text-muted-foreground [&_svg]:size-4";

/** What the URL field says when its text is not a web address. */
const BAD_URL = "Enter a web address that starts with http:// or https://";

/** "Icon": the chip's icon now; opens the choice of the page's icon, a Lucide icon or none. */
function IconMenu({ board, el }: { board: Board; el: LinkElement }) {
   const [open, setOpen] = useState(false);
   const [choice, setChoice] = useState(() => iconChoice(el));
   const lucide = iconChoice(el) === "icon" ? el.icon : undefined;
   return (
      <Popover
         open={open}
         onOpenChange={(o) => {
            if (o) setChoice(iconChoice(el));
            setOpen(o);
         }}
      >
         <Tooltip content="Icon" side="bottom">
            <PopoverTrigger asChild>
               <Button variant="ghost" size="sm" aria-label="Icon" className={cn(BUTTON, "gap-1")}>
                  <span className="flex size-4 items-center justify-center text-foreground">
                     <ChipIconView el={el} favicon />
                  </span>
                  <ChevronDown className="size-3!" />
               </Button>
            </PopoverTrigger>
         </Tooltip>
         <PopoverContent
            side="bottom"
            align="start"
            data-element={el.id}
            className="flex w-auto flex-col gap-2 p-2"
         >
            <ToggleGroup
               type="single"
               aria-label="Icon"
               value={choice}
               onValueChange={(v) => {
                  if (!v) return;
                  setChoice(v as typeof choice);
                  if (v === "site") board.setLinkIcon(el.id, LINK_ICON_FAVICON);
                  if (v === "none") board.setLinkIcon(el.id, LINK_ICON_NONE);
               }}
               className="flex w-full rounded-lg"
            >
               <ToggleGroupItem value="site" className="flex-1 rounded-md px-1.5">
                  Site
               </ToggleGroupItem>
               <ToggleGroupItem value="icon" className="flex-1 rounded-md px-1.5">
                  Icon
               </ToggleGroupItem>
               <ToggleGroupItem value="none" className="flex-1 rounded-md px-1.5">
                  None
               </ToggleGroupItem>
            </ToggleGroup>
            {choice === "icon" && (
               <IconPicker
                  current={lucide}
                  onPick={(name) => {
                     board.setLinkIcon(el.id, name);
                     setOpen(false);
                  }}
               />
            )}
         </PopoverContent>
      </Popover>
   );
}

/**
 * "Edit link": the URL, all of it selected, and whether the chip's text comes from the new page.
 * Opened by its button or the menu's Edit link… (`linkUrlOpen`). Saves only a web address.
 */
function EditLink({ board, el }: { board: Board; el: LinkElement }) {
   const open = useUi(board.ui, (s) => s.linkUrlOpen);
   const [url, setUrl] = useState(el.url);
   const [fresh, setFresh] = useState(false);
   const [error, setError] = useState<string | null>(null);
   const input = useRef<HTMLInputElement>(null);
   const setOpen = (linkUrlOpen: boolean) => board.ui.set({ linkUrlOpen });
   // Each time it opens: the link's URL now.
   // biome-ignore lint/correctness/useExhaustiveDependencies: only on open
   useEffect(() => {
      if (!open) return;
      setUrl(el.url);
      setFresh(false);
      setError(null);
   }, [open]);
   const save = (e: FormEvent) => {
      e.preventDefault();
      if (!board.setLinkUrl(el.id, url, fresh)) {
         setError(BAD_URL);
         input.current?.focus();
         return;
      }
      setOpen(false);
   };
   return (
      <Popover open={open} onOpenChange={setOpen}>
         <Tooltip content="Edit link" side="bottom">
            <PopoverTrigger asChild>
               <Button variant="ghost" size="sm" aria-label="Edit link" className={BUTTON}>
                  <Pencil />
               </Button>
            </PopoverTrigger>
         </Tooltip>
         <PopoverContent
            side="bottom"
            align="start"
            data-element={el.id}
            className="w-80 p-3"
            onOpenAutoFocus={(e) => {
               e.preventDefault();
               input.current?.focus();
               input.current?.select();
            }}
         >
            <form onSubmit={save} className="flex flex-col gap-2">
               <label htmlFor="cv-link-url" className="text-xs font-medium select-none">
                  Link
               </label>
               <Input
                  id="cv-link-url"
                  ref={input}
                  value={url}
                  aria-invalid={!!error}
                  onChange={(e) => {
                     setUrl(e.target.value);
                     setError(null);
                  }}
                  className="h-8"
               />
               {error && <p className="text-xs text-destructive select-text">{error}</p>}
               <label className="flex items-center gap-2 text-xs select-none">
                  <Checkbox checked={fresh} onCheckedChange={(c) => setFresh(c === true)} />
                  Also update text from the new page
               </label>
               <div className="flex justify-end gap-2 pt-1">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
                     Cancel
                  </Button>
                  <Button type="submit" size="sm">
                     Save
                  </Button>
               </div>
            </form>
         </PopoverContent>
      </Popover>
   );
}

function Action({
   label,
   icon: Icon,
   shortcut,
   onClick,
}: {
   label: string;
   icon: typeof Type;
   shortcut?: string[];
   onClick: () => void;
}) {
   return (
      <Tooltip content={label} shortcut={shortcut} side="bottom">
         <Button variant="ghost" size="sm" aria-label={label} className={BUTTON} onClick={onClick}>
            <Icon />
         </Button>
      </Tooltip>
   );
}

/** "Copy link": puts the link's URL on the clipboard; a check for a moment after. */
function CopyLink({ url }: { url: string }) {
   const [copied, copy] = useCopied();
   return (
      <Action
         label={copied ? "Copied" : "Copy link"}
         icon={copied ? Check : Copy}
         onClick={() => void copy(url)}
      />
   );
}

/** The toolbar's gap above its link, screen px. */
const GAP = 10;

/**
 * The middle of link `id`'s top edge in `layer`'s px; null until both are known. Follows the link
 * and the camera.
 */
function useTopMiddle(
   id: string | null,
   layer: HTMLElement | null,
): { x: number; y: number } | null {
   const rf = useReactFlow();
   const node = useInternalNode(id ?? "");
   // Re-render as the camera moves.
   useViewport();
   if (!id || !node || !layer) return null;
   const { x, y } = node.internals.positionAbsolute;
   const w = node.measured.width ?? node.width ?? 0;
   const p = rf.flowToScreenPosition({ x: x + w / 2, y });
   const r = layer.getBoundingClientRect();
   return { x: p.x - r.left, y: p.y - r.top };
}

/**
 * The toolbar over the link selected alone (not while it is dragged, resized or edited). A chip:
 * Icon, Text, Edit link, Show as card, Open link. A card: Edit link, Refresh preview, Show as link,
 * Open link. Each has Copy link before Open link. In screen size at any zoom.
 *
 * Drawn in `layer` (the board's `.cv-ui` layer, over React Flow), not in React Flow's own layers:
 * WebKit painted arrows and elements over React Flow's `NodeToolbar` whatever its z-index.
 */
export const LinkToolbar = memo(function LinkToolbar({
   board,
   layer,
}: {
   board: Board;
   layer: HTMLElement | null;
}) {
   const selection = useUi(board.ui, (s) => s.selection);
   const gesture = useUi(board.ui, (s) => s.gesture);
   const editing = useUi(board.ui, (s) => s.editing);
   const id = selection.length === 1 ? selection[0]! : null;
   const refs = useIssueRefs();
   // Only the selected link (null for anything else): other changes do not render the toolbar.
   const link = useDocSelect(
      board,
      useCallback(
         (doc: CanvasDoc) => {
            const el = id ? doc.elements.find((e) => e.id === id) : undefined;
            return el?.type === "link" ? el : null;
         },
         [id],
      ),
   );
   // The Edit link popover closes with the selection.
   // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the selected link changes
   useEffect(() => () => board.ui.set({ linkUrlOpen: false }), [board, id]);
   const at = useTopMiddle(link?.id ?? null, layer);
   if (!link || gesture || editing || !at || !layer) return null;
   const linear = !!refs?.connected && isLinearUrl(link.url);
   const chip = linear ? link.display === "link" : showsAsChip(link);
   const open = () => board.openLink(link.id);
   return (
      <Portal container={layer}>
         <div
            className="absolute"
            style={{
               left: at.x,
               top: at.y,
               transform: `translate(-50%, calc(-100% - ${GAP}px))`,
            }}
         >
            <div
               data-element={link.id}
               className={cn(
                  PANEL,
                  "nodrag nopan nowheel flex items-center gap-0.5 p-1 select-none",
               )}
            >
               {chip && !linear && <IconMenu board={board} el={link} />}
               {chip && !linear && (
                  <Action label="Text" icon={Type} onClick={() => board.startEditing(link.id)} />
               )}
               <EditLink board={board} el={link} />
               {/* A card whose page could not be read shows as a chip: it can try again. */}
               {!linear && (!chip || link.preview?.error) && (
                  <Action
                     label="Refresh preview"
                     icon={RefreshCw}
                     onClick={() => void board.fetchPreview(link.id, true)}
                  />
               )}
               <span className="mx-1 h-5 w-px bg-border" />
               {link.display === "link" ? (
                  <Action
                     label="Show as card"
                     icon={PanelTop}
                     onClick={() => board.setLinkDisplay(link.id, "card")}
                  />
               ) : (
                  <Action
                     label="Show as link"
                     icon={Link2}
                     onClick={() => board.setLinkDisplay(link.id, "link")}
                  />
               )}
               <CopyLink url={link.url} />
               <Action
                  label="Open link"
                  icon={ExternalLink}
                  shortcut={["⌘", "click"]}
                  onClick={open}
               />
            </div>
         </div>
      </Portal>
   );
});
