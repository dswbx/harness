import {
   Button,
   cn,
   Popover,
   PopoverAnchor,
   PopoverContent,
   PopoverTrigger,
   ScrollArea,
   Switch,
   ToggleGroup,
   ToggleGroupItem,
   Tooltip,
} from "@harness/ui";
import { ImageDown, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
   type BoardBackground,
   type BoardOptions,
   GRID_SIZES,
   resetBoardOptions,
   setBoardOptions,
   useBoardOptions,
} from "../board/boardOptions";
import { PANEL } from "../board/chrome";

const LINE = "color-mix(in oklab, var(--foreground) 30%, transparent)";
const LINE_MAJOR = "color-mix(in oklab, var(--foreground) 55%, transparent)";

/** Small CSS-pattern swatches of the backgrounds (the popover is outside the board: own colors). */
const SWATCH: Record<BoardBackground, React.CSSProperties> = {
   blank: {},
   dots: {
      backgroundImage: `radial-gradient(${LINE_MAJOR} 1px, transparent 1.3px)`,
      backgroundSize: "8px 8px",
   },
   grid: {
      backgroundImage: `linear-gradient(${LINE} 1px, transparent 1px), linear-gradient(90deg, ${LINE} 1px, transparent 1px)`,
      backgroundSize: "8px 8px",
   },
   gridPlus: {
      backgroundImage: `linear-gradient(${LINE_MAJOR} 1px, transparent 1px), linear-gradient(90deg, ${LINE_MAJOR} 1px, transparent 1px), linear-gradient(${LINE} 1px, transparent 1px), linear-gradient(90deg, ${LINE} 1px, transparent 1px)`,
      backgroundSize: "32px 32px, 32px 32px, 8px 8px, 8px 8px",
   },
};

const BACKGROUNDS: { id: BoardBackground; label: string }[] = [
   { id: "blank", label: "Blank" },
   { id: "dots", label: "Dots" },
   { id: "grid", label: "Grid" },
   { id: "gridPlus", label: "Grid +" },
];

/** A segmented control for a choice among a few; a click on the chosen one keeps it. */
function Choice<K extends keyof BoardOptions>({
   label,
   name,
   value,
   items,
}: {
   label: string;
   name: K;
   value: BoardOptions[K];
   items: readonly { value: BoardOptions[K] & string; label: string }[];
}) {
   return (
      <Row label={label}>
         <ToggleGroup
            type="single"
            aria-label={label}
            value={String(value)}
            onValueChange={(v) => {
               const hit = items.find((i) => i.value === v);
               if (hit) setBoardOptions({ [name]: hit.value } as Partial<BoardOptions>);
            }}
         >
            {items.map((i) => (
               <ToggleGroupItem key={i.value} value={i.value} className="px-2.5">
                  {i.label}
               </ToggleGroupItem>
            ))}
         </ToggleGroup>
      </Row>
   );
}

function Row({
   label,
   hint,
   htmlFor,
   children,
}: {
   label: string;
   hint?: string;
   htmlFor?: string;
   children: ReactNode;
}) {
   return (
      <div className="flex min-h-[30px] items-center justify-between gap-3">
         <div className="flex min-w-0 flex-col">
            <label htmlFor={htmlFor} className="text-xs text-foreground">
               {label}
            </label>
            {hint && <span className="text-[11px] text-muted-foreground">{hint}</span>}
         </div>
         {children}
      </div>
   );
}

function Toggle({
   label,
   hint,
   name,
   checked,
}: {
   label: string;
   hint?: string;
   name: keyof BoardOptions;
   checked: boolean;
}) {
   const id = useId();
   return (
      <Row label={label} hint={hint} htmlFor={id}>
         <Switch
            id={id}
            checked={checked}
            onCheckedChange={(v) => setBoardOptions({ [name]: v } as Partial<BoardOptions>)}
         />
      </Row>
   );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
   return (
      <section className="flex flex-col gap-2">
         <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            {title}
         </h3>
         {children}
      </section>
   );
}

/**
 * "Board options": an icon button at the board's top left that opens the options for all boards
 * (`BoardOptions`). Escape or a press outside closes it. `onExport`: its Export board… (the whole
 * board as an image).
 */
export function BoardOptionsMenu({ onExport }: { onExport?: () => void }) {
   const o = useBoardOptions();
   const [open, setOpen] = useState(false);
   // Export board… opened a dialog: the closing popover must not take the focus back.
   const exporting = useRef(false);
   const trigger = useRef<HTMLButtonElement>(null);
   // A press on the button is under way (pointerdown until just after its pointerup). Seen on the
   // window first: the board focuses itself on pointerdown before the button's own handlers run.
   const pressing = useRef(false);
   useEffect(() => {
      const down = (e: PointerEvent) => {
         if (!trigger.current?.contains(e.target as Node)) return;
         pressing.current = true;
      };
      const up = () =>
         setTimeout(() => {
            pressing.current = false;
         });
      window.addEventListener("pointerdown", down, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", up, true);
      return () => {
         window.removeEventListener("pointerdown", down, true);
         window.removeEventListener("pointerup", up, true);
         window.removeEventListener("pointercancel", up, true);
      };
   }, []);
   return (
      <Popover open={open} onOpenChange={setOpen}>
         {/* The menu lines up with the button's panel, not the button inside it. */}
         <PopoverAnchor asChild>
            <div className={cn(PANEL, "absolute top-3 left-3 z-[12] p-1")}>
               <Tooltip content="Board options" side="right">
                  <PopoverTrigger asChild>
                     <Button
                        ref={trigger}
                        variant="ghost"
                        size="sm"
                        aria-label="Board options"
                        className="size-8 rounded-md px-0 text-muted-foreground [&_svg]:size-4"
                     >
                        <SlidersHorizontal />
                     </Button>
                  </PopoverTrigger>
               </Tooltip>
            </div>
         </PopoverAnchor>
         <PopoverContent
            align="start"
            className="w-72 p-0 select-none"
            // A press on the button is its own toggle, not a press outside that closes and reopens.
            // A press on the button is its own toggle. The board takes focus on that press (a focus
            // outside, often after it): no reason to close either. Presses on the board close it
            // through that focus (React Flow keeps their pointerdown from the document).
            onCloseAutoFocus={(e) => {
               if (!exporting.current) return;
               exporting.current = false;
               e.preventDefault();
            }}
            onInteractOutside={(e) => {
               if (pressing.current || trigger.current?.contains(e.target as Node))
                  e.preventDefault();
            }}
         >
            <ScrollArea
               className="max-h-[calc(var(--radix-popover-content-available-height)-2.75rem)]"
               viewportClassName="max-h-[inherit]"
            >
               <div className="flex flex-col gap-4 p-3">
                  <Section title="Background">
                     <ToggleGroup
                        type="single"
                        aria-label="Background"
                        value={o.background}
                        onValueChange={(v) => {
                           const hit = BACKGROUNDS.find((b) => b.id === v);
                           if (hit) setBoardOptions({ background: hit.id });
                        }}
                        className="grid h-auto w-full grid-cols-4 gap-1 rounded-lg p-1"
                     >
                        {BACKGROUNDS.map((b) => (
                           <ToggleGroupItem
                              key={b.id}
                              value={b.id}
                              aria-label={b.label}
                              className="h-auto flex-col gap-1 rounded-md px-1 py-1 text-[11px]"
                           >
                              <span
                                 aria-hidden
                                 className="block h-7 w-full rounded-sm border bg-background"
                                 style={SWATCH[b.id]}
                              />
                              {b.label}
                           </ToggleGroupItem>
                        ))}
                     </ToggleGroup>
                  </Section>
                  <Section title="Grid">
                     <Toggle label="Snap to grid" hint="⌘ held: off" name="snap" checked={o.snap} />
                     {o.snap && (
                        <Row label="Grid size">
                           <ToggleGroup
                              type="single"
                              aria-label="Grid size"
                              value={String(o.gridSize)}
                              onValueChange={(v) => {
                                 const n = GRID_SIZES.find((g) => String(g) === v);
                                 if (n) setBoardOptions({ gridSize: n });
                              }}
                           >
                              {GRID_SIZES.map((g) => (
                                 <ToggleGroupItem key={g} value={String(g)} className="px-2.5">
                                    {g}
                                 </ToggleGroupItem>
                              ))}
                           </ToggleGroup>
                        </Row>
                     )}
                  </Section>
                  <Section title="Side chats">
                     <Toggle label="Show resolved" name="showResolved" checked={o.showResolved} />
                     <Toggle
                        label="Close on outside click"
                        name="closeSideOnOutside"
                        checked={o.closeSideOnOutside}
                     />
                     <Choice
                        label="Zoomed out"
                        name="zoomedOut"
                        value={o.zoomedOut}
                        items={[
                           { value: "card", label: "Card" },
                           { value: "dot", label: "Dot" },
                           { value: "hide", label: "Hide" },
                        ]}
                     />
                  </Section>
                  <Section title="View">
                     <Toggle label="Task links" name="taskLinks" checked={o.taskLinks} />
                     <Toggle
                        label="Relation labels"
                        hint="Linear lines say how issues relate"
                        name="linearLabels"
                        checked={o.linearLabels}
                     />
                     <Toggle
                        label="Highlight Agent edits"
                        name="highlightEdits"
                        checked={o.highlightEdits}
                     />
                     <Choice
                        label="Scroll wheel"
                        name="wheel"
                        value={o.wheel}
                        items={[
                           { value: "pan", label: "Pan" },
                           { value: "zoom", label: "Zoom" },
                        ]}
                     />
                     <Choice
                        label="On open"
                        name="onOpen"
                        value={o.onOpen}
                        items={[
                           { value: "restore", label: "Restore view" },
                           { value: "fit", label: "Fit all" },
                        ]}
                     />
                  </Section>
                  {onExport && (
                     <Section title="Export">
                        <Button
                           variant="outline"
                           size="sm"
                           className="h-7 w-full text-xs"
                           onClick={() => {
                              exporting.current = true;
                              setOpen(false);
                              onExport();
                           }}
                        >
                           <ImageDown /> Export board as image…
                        </Button>
                     </Section>
                  )}
               </div>
            </ScrollArea>
            <div className="flex shrink-0 items-center justify-between gap-2 border-t px-3 py-2">
               <span className="text-[11px] text-muted-foreground">Applies to all boards</span>
               <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={resetBoardOptions}
               >
                  Reset
               </Button>
            </div>
         </PopoverContent>
      </Popover>
   );
}
