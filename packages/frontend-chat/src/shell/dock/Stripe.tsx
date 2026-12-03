import {
   Button,
   ContextMenu,
   ContextMenuContent,
   ContextMenuTrigger,
   cn,
   Tooltip,
} from "@harness/ui";
import { AppWindow } from "lucide-react";
import { Fragment, type PointerEvent, type ReactNode } from "react";
import type { PanelDot } from "../../panels/contract";
import { ZONE_LABEL, type Zone } from "./model";
import type { DragState } from "./panelDrag";

/** The color of a stripe icon's dot: a change (the accent), or a state tone (green, amber, red). */
const DOT_TONE: Record<string, string> = {
   true: "bg-primary",
   ok: "bg-emerald-500",
   busy: "bg-amber-500",
   error: "bg-red-500",
};

export type StripeItem = {
   id: string;
   /** Position in its zone's full list (stripes show only the panels that exist), for drops. */
   index: number;
   label: string;
   tip: string;
   /** Shown as a badge in the tooltip (e.g. how many artifacts). */
   count?: number;
   /** Keys shown in the tooltip. */
   shortcut?: string[];
   icon: ReactNode;
   on: boolean;
   /** Changed while it was closed (`true`), or a state tone. */
   dot: PanelDot;
   /** Open in a window of its own: a window badge; a click focuses that window. */
   popped?: boolean;
};

/** Zones of a stripe, top to bottom: upper, lower, then the bottom corner (after the spacer; none in the Quick overlay). */
export type StripeGroup = { zone: Zone; items: StripeItem[] };

/**
 * A stripe of panel icons along the left or right edge: two side zones, a separator, and the bottom zone
 * at the foot. Click toggles a panel (a popped one: focuses its window); dragging an icon moves it (a dashed slot shows where it lands);
 * right-click opens `menu` (the panel's menu, as in its ⋮ menu).
 * `overlay`: the stripe is empty and hidden except while dragging, then it covers the edge as a drop target.
 */
export function Stripe({
   side,
   groups,
   drag,
   overlay,
   onToggle,
   onPress,
   menu,
}: {
   side: "left" | "right";
   groups: [StripeGroup, StripeGroup, StripeGroup?];
   drag: DragState | null;
   overlay?: boolean;
   onToggle: (id: string) => void;
   onPress: (item: StripeItem, e: PointerEvent) => void;
   /** The entries of an icon's context menu. Absent: no context menu. */
   menu?: (id: string) => ReactNode;
}) {
   const button = (it: StripeItem) => (
      <Tooltip
         content={
            <span className="flex items-center gap-1.5">
               {it.tip}
               {it.count != null && (
                  <span className="rounded-full bg-muted px-1.5 text-[10px] font-semibold text-foreground tabular-nums">
                     {it.count}
                  </span>
               )}
            </span>
         }
         shortcut={it.shortcut}
         side={side === "left" ? "right" : "left"}
         className={drag ? "hidden" : undefined}
      >
         <Button
            size="icon"
            variant="ghost"
            data-drop-index={it.index}
            className={cn(
               "relative size-7 touch-none text-muted-foreground hover:text-accent-foreground",
               it.on &&
                  "bg-accent text-accent-foreground islands:bg-island-active islands:hover:bg-island-active",
               drag?.id === it.id && "opacity-35",
            )}
            aria-label={it.label}
            aria-pressed={it.on}
            onPointerDown={(e) => onPress(it, e)}
            onClick={() => onToggle(it.id)}
         >
            {it.icon}
            {it.dot && (
               <span
                  data-dot={it.dot === true ? "change" : it.dot}
                  className={cn(
                     "absolute right-1 top-1 size-2 rounded-full",
                     DOT_TONE[`${it.dot}`],
                  )}
               />
            )}
            {it.popped && (
               <span
                  data-testid="window-badge"
                  className="absolute right-0 bottom-0 grid size-3 place-items-center rounded-sm bg-background text-foreground [&>svg]:size-2.5!"
               >
                  <AppWindow />
               </span>
            )}
         </Button>
      </Tooltip>
   );
   const group = (g: StripeGroup) => {
      const hot = drag?.target?.zone === g.zone;
      const at = hot ? (drag.target!.index ?? Infinity) : -1;
      const marker = (
         <div
            key="slot"
            aria-hidden
            className="size-8 shrink-0 rounded-md border-[1.5px] border-dashed border-blue-500 bg-blue-500/15"
         />
      );
      // The dashed slot goes before the first icon at or after the insert index.
      const before = g.items.findIndex((i) => i.index >= at);
      const slotAt = !hot ? -1 : before < 0 ? g.items.length : before;
      return (
         <div
            data-drop-zone={g.zone}
            role="group"
            aria-label={ZONE_LABEL[g.zone]}
            className={cn(
               "flex w-9 flex-col items-center gap-1 rounded-lg py-1",
               drag && "min-h-9 outline-1 outline-dashed outline-border",
               hot && "bg-blue-500/10 outline-blue-500/70",
            )}
         >
            {g.items.map((it, i) => (
               <Fragment key={it.id}>
                  {i === slotAt && marker}
                  {menu ? (
                     <ContextMenu>
                        <ContextMenuTrigger asChild>{button(it)}</ContextMenuTrigger>
                        <ContextMenuContent className="w-48">{menu(it.id)}</ContextMenuContent>
                     </ContextMenu>
                  ) : (
                     button(it)
                  )}
               </Fragment>
            ))}
            {slotAt === g.items.length && marker}
         </div>
      );
   };
   return (
      <nav
         aria-label={side === "left" ? "Left panels" : "Right panels"}
         className={cn(
            "flex w-10 shrink-0 flex-col items-center bg-background py-0.5",
            side === "left" ? "border-r" : "border-l",
            overlay && "absolute inset-y-0 left-0 z-40",
            // Islands layout: the stripe sits on the ground (the drag-only overlay stripe keeps its fill).
            !overlay && "islands:border-0 islands:bg-transparent",
         )}
      >
         {group(groups[0])}
         {/* Only between two filled zones (and while dragging, to tell the two drop targets apart). */}
         {(drag || (groups[0].items.length > 0 && groups[1].items.length > 0)) && (
            <div className="m-px h-px w-5 shrink-0 bg-border" />
         )}
         {group(groups[1])}
         {groups[2] && (
            <>
               <div className="flex-1" />
               {group(groups[2])}
            </>
         )}
      </nav>
   );
}
