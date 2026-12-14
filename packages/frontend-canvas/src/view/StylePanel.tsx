import { localPref } from "@harness/frontend-kit/lib";
import {
   Button,
   cn,
   Popover,
   PopoverContent,
   PopoverTrigger,
   ToggleGroup,
   ToggleGroupItem,
   Tooltip,
} from "@harness/ui";
import {
   ArrowDown,
   ArrowDownToLine,
   ArrowLeft,
   ArrowLeftToLine,
   ArrowRight,
   ArrowRightToLine,
   ArrowUp,
   ArrowUpToLine,
   ChevronDown,
   Focus,
   Shapes,
} from "lucide-react";
import { memo, type ReactNode, useCallback, useState } from "react";
import type { Board, StylePatch } from "../board/board";
import { useBoardOptions } from "../board/boardOptions";
import { PANEL } from "../board/chrome";
import { useUi } from "../board/uiState";
import { useDocSelect } from "../board/useDocSelect";
import { labelAtOf } from "../doc/brace";
import {
   COLOR_LABEL,
   type ColorName,
   type Heads,
   SIZES,
   type Size,
   type StyleDefaults,
   sizeOfFont,
   strokeColor,
   styleOf,
} from "../doc/look";
import { MARKS, type Mark, type MarkState, markState, textFieldOf } from "../doc/runs";
import {
   type CanvasDoc,
   type CanvasElement,
   COLORS,
   type Facing,
   type LabelAt,
} from "../doc/schema";
import { ALIGN_ACTIONS, type ArrangeAction, DISTRIBUTE_ACTIONS } from "./arrange";
import { IconPicker } from "./IconPicker";
import { MARK_BUTTONS, PRESSED, SIZE_LABEL } from "./textFormat";

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
   <div className="flex flex-col gap-1">
      <div className="px-0.5 text-[11px] font-medium text-muted-foreground">{label}</div>
      {children}
   </div>
);

function Seg<T extends string>({
   label,
   value,
   options,
   onPick,
}: {
   label: string;
   value: string | undefined;
   options: [T, ReactNode][];
   onPick: (v: T) => void;
}) {
   return (
      <ToggleGroup
         type="single"
         aria-label={label}
         value={value ?? ""}
         onValueChange={(v) => {
            if (v) onPick(v as T);
         }}
         className="flex w-full rounded-lg"
      >
         {options.map(([v, text]) => (
            <ToggleGroupItem key={v} value={v} className="flex-1 rounded-md px-1.5">
               {text}
            </ToggleGroupItem>
         ))}
      </ToggleGroup>
   );
}

/** A style value of an element, in the panel's terms (a text's font size as a size key). */
function styleValue(e: CanvasElement, key: keyof StyleDefaults | "bend"): string | undefined {
   const st = styleOf(e);
   switch (key) {
      case "color":
         return st.color;
      case "fill":
         return e.type === "rect" || e.type === "ellipse" || e.type === "frame"
            ? st.fill
            : undefined;
      case "strokeWidth":
         return e.type === "rect" ||
            e.type === "ellipse" ||
            e.type === "arrow" ||
            e.type === "brace" ||
            e.type === "icon"
            ? st.strokeWidth
            : undefined;
      case "size":
         return e.type === "text"
            ? sizeOfFont(e.fontSize)
            : e.type === "rect" || e.type === "ellipse" || e.type === "brace" || e.type === "icon"
              ? st.size
              : undefined;
      case "weight":
         return e.type === "text" ? e.weight : undefined;
      case "align":
         return e.type === "text" ? e.align : undefined;
      case "heads":
         return e.type === "arrow" ? e.heads : undefined;
      case "bend":
         if (e.type !== "arrow") return undefined;
         return e.route === "step" ? "step" : e.bend === 0 ? "straight" : "curved";
   }
}

const LOOK_KEYS = [
   "color",
   "fill",
   "strokeWidth",
   "size",
   "weight",
   "align",
   "heads",
   "bend",
] as const satisfies (keyof StyleDefaults | "bend")[];

/** All the panel reads of an element, as one string: its look, not its place or size. */
function lookOf(e: CanvasElement): string {
   return [
      e.id,
      e.type,
      ...LOOK_KEYS.map((k) => styleValue(e, k)),
      e.type === "brace" ? e.facing : "",
      e.type === "brace" || e.type === "icon" ? labelAtOf(e) : "",
      e.type === "icon" ? e.name : "",
      ...MARKS.map((m) => markState([e], m)),
   ].join("\u0000");
}

/** The same elements with the same look (a moved element is still the same to the panel). */
const sameLooks = (a: CanvasElement[], b: CanvasElement[]) =>
   a.length === b.length && a.every((e, i) => e === b[i] || lookOf(e) === lookOf(b[i]!));

/** The value the selection shares, or undefined when it is mixed. */
function common(els: CanvasElement[], key: keyof StyleDefaults | "bend"): string | undefined {
   const vals = new Set(els.map((e) => styleValue(e, key)).filter((v) => v !== undefined));
   return vals.size === 1 ? [...vals][0] : undefined;
}

/** Icon buttons with a tooltip: one choice of a few (a brace's facing, a label's place). */
function IconSeg<T extends string>({
   label,
   value,
   options,
   onPick,
}: {
   label: string;
   value: string | undefined;
   options: [T, string, typeof Focus][];
   onPick: (v: T) => void;
}) {
   return (
      <ToggleGroup
         type="single"
         aria-label={label}
         value={value ?? ""}
         onValueChange={(v) => {
            if (v) onPick(v as T);
         }}
         className="flex w-full rounded-lg"
      >
         {options.map(([v, text, Icon]) => (
            <Tooltip key={v} content={text}>
               <ToggleGroupItem value={v} aria-label={text} className="flex-1 rounded-md px-1.5">
                  <Icon className="size-4" />
               </ToggleGroupItem>
            </Tooltip>
         ))}
      </ToggleGroup>
   );
}

const FACING_OPTIONS: [Facing, string, typeof Focus][] = [
   ["left", "Facing left", ArrowLeft],
   ["right", "Facing right", ArrowRight],
   ["up", "Facing up", ArrowUp],
   ["down", "Facing down", ArrowDown],
];
const LABEL_AT_OPTIONS: [LabelAt, string, typeof Focus][] = [
   ["left", "Label left", ArrowLeftToLine],
   ["right", "Label right", ArrowRightToLine],
   ["top", "Label above", ArrowUpToLine],
   ["bottom", "Label below", ArrowDownToLine],
   ["center", "Label on it", Focus],
];

/** The value of a field the selected braces and icons share, or undefined when mixed. */
function shared(els: CanvasElement[], pick: (e: CanvasElement) => string | undefined) {
   const vals = new Set(els.map(pick).filter((v) => v !== undefined));
   return vals.size === 1 ? [...vals][0] : undefined;
}

const SIZE_OPTIONS: [Size, string][] = SIZES.map((s) => [s, SIZE_LABEL[s].text]);

/** The Finder's panel (`finder/Finder.tsx`): bottom edge above the board's bottom, least height, px. */
const FINDER_BOTTOM = 60;
const FINDER_MIN = 160;
const GAP = 8;

/**
 * While the panel shows, keeps the Finder's panel and the minimap under it (`BoardView`) clear of
 * it, with CSS variables on the board's UI layer: `--cv-finder-max` (their height below this panel)
 * when there is room for them there, else `--cv-finder-shift` (they move left of this panel).
 * `minimapH`: the open minimap's height (0: closed), it needs its room too.
 */
function keepFinderClear(el: HTMLDivElement | null, minimapH: number) {
   const layer = el?.parentElement;
   if (!el || !layer) return;
   const least = FINDER_MIN + (minimapH ? minimapH + GAP : 0);
   const set = () => {
      const below = layer.clientHeight - FINDER_BOTTOM - (el.offsetTop + el.offsetHeight) - GAP;
      if (below >= least) {
         layer.style.setProperty("--cv-finder-max", `${below}px`);
         layer.style.removeProperty("--cv-finder-shift");
      } else {
         layer.style.removeProperty("--cv-finder-max");
         layer.style.setProperty("--cv-finder-shift", `${el.offsetWidth + GAP}px`);
      }
   };
   set();
   const ro = new ResizeObserver(set);
   ro.observe(el);
   ro.observe(layer);
   return () => {
      ro.disconnect();
      layer.style.removeProperty("--cv-finder-max");
      layer.style.removeProperty("--cv-finder-shift");
   };
}

/**
 * Tells whether the panel would touch the toolbar (`data-cv-toolbar`, top center) in the same
 * row: then the panel goes below the toolbar's row. Calls `setLow` on a change.
 */
function avoidToolbar(el: HTMLDivElement | null, setLow: (low: boolean) => void) {
   const layer = el?.parentElement;
   if (!el || !layer) return;
   const set = () => {
      const bar = layer.querySelector("[data-cv-toolbar]");
      if (!bar) return setLow(false);
      // Left and top moves do not change the width: the panel's left edge is the same in both rows.
      setLow(el.getBoundingClientRect().left < bar.getBoundingClientRect().right + GAP);
   };
   set();
   const ro = new ResizeObserver(set);
   ro.observe(el);
   ro.observe(layer);
   const bar = layer.querySelector("[data-cv-toolbar]");
   if (bar) ro.observe(bar);
   return () => ro.disconnect();
}

/** "Icon": opens the picker to change the name of the selected icons. */
function IconButton({ board, els }: { board: Board; els: CanvasElement[] }) {
   const [open, setOpen] = useState(false);
   const name = shared(els, (e) => (e.type === "icon" ? e.name : undefined));
   return (
      <Popover open={open} onOpenChange={setOpen}>
         <PopoverTrigger asChild>
            <Button variant="outline" size="sm" className="w-full justify-start gap-2">
               <Shapes className="size-4" />
               <span className="truncate">{name ? `Icon: ${name}` : "Icon"}</span>
            </Button>
         </PopoverTrigger>
         <PopoverContent side="left" align="start" className="w-auto p-2">
            <IconPicker
               current={name}
               onPick={(n) => {
                  board.setFields(["icon"], { name: n });
                  setOpen(false);
               }}
            />
         </PopoverContent>
      </Popover>
   );
}

/** Icon buttons that run an action each (not a choice: none stays selected), in a segmented track. */
function ActionRow({ board, actions }: { board: Board; actions: ArrangeAction[] }) {
   return (
      <div className="flex h-[30px] w-full items-center gap-0.5 rounded-lg border bg-muted p-0.5">
         {actions.map((a) => (
            <Tooltip key={a.id} content={a.label}>
               <Button
                  variant="ghost"
                  aria-label={a.label}
                  onClick={() => board.arrange(a.how)}
                  className="h-full flex-1 rounded-md px-0 text-muted-foreground hover:bg-background hover:text-foreground dark:hover:bg-accent"
               >
                  <a.icon />
               </Button>
            </Tooltip>
         ))}
      </div>
   );
}

/** What the selection can do: align (2+ units, or one in a frame), distribute (3+). */
function useArrangeable(board: Board, selection: readonly string[]) {
   const key = useDocSelect(
      board,
      useCallback(
         () =>
            selection.length
               ? `${board.canArrange("align")} ${board.canArrange("distribute")}`
               : "false false",
         [board, selection],
      ),
   );
   const [align, distribute] = key.split(" ").map((v) => v === "true");
   return { align: !!align, distribute: !!distribute };
}

/**
 * "Text": bold, italic, underline and strikethrough of the whole text of the selected elements that
 * have text. Pressed: all of it has the mark; dashed: some of it; a click sets it on all (or, when
 * all has it, clears it): one undo step. Off while a text is edited: the format bar does it there.
 */
function TextMarks({
   board,
   els,
   disabled,
}: {
   board: Board;
   els: CanvasElement[];
   disabled: boolean;
}) {
   const states = Object.fromEntries(
      MARK_BUTTONS.map((m) => [m.mark, markState(els, m.mark)]),
   ) as Record<Mark, MarkState>;
   return (
      <ToggleGroup
         type="multiple"
         aria-label="Text"
         value={MARK_BUTTONS.filter((m) => states[m.mark] === "on").map((m) => m.mark)}
         className="flex w-full rounded-lg"
      >
         {MARK_BUTTONS.map(({ mark, label, icon: Icon }) => (
            <Tooltip key={mark} content={label}>
               <ToggleGroupItem
                  value={mark}
                  aria-label={label}
                  disabled={disabled}
                  aria-pressed={states[mark] === "mixed" ? "mixed" : states[mark] === "on"}
                  className={cn(
                     "flex-1 rounded-md border border-transparent px-1.5",
                     PRESSED,
                     states[mark] === "mixed" &&
                        "border-dashed border-foreground/40 text-foreground",
                  )}
                  onClick={() => board.setMarks(mark, states[mark] !== "on")}
               >
                  <Icon className="size-4" />
               </ToggleGroupItem>
            </Tooltip>
         ))}
      </ToggleGroup>
   );
}

/** The panel shows only its title row (for all canvases, across windows). */
const collapsedPref = localPref("harness.canvas.styleCollapsed", false);

/** Style of the selection; with nothing selected, the style of new elements. Collapsible to its title row. */
export const StylePanel = memo(function StylePanel({ board }: { board: Board }) {
   const collapsed = collapsedPref.use();
   const options = useBoardOptions();
   const minimapH = options.minimap ? options.minimapSize.h : 0;
   const [low, setLow] = useState(false);
   const clearRef = useCallback(
      (el: HTMLDivElement | null) => {
         const a = keepFinderClear(el, minimapH);
         const b = avoidToolbar(el, setLow);
         return () => {
            a?.();
            b?.();
         };
      },
      [minimapH],
   );
   const selection = useUi(board.ui, (s) => s.selection);
   const editing = useUi(board.ui, (s) => s.editing !== null);
   // A selected Dependency Line has no style of its own (its look comes from the Tasks).
   const depLine = useUi(board.ui, (s) => s.depLine !== null);
   const defaults = useUi(board.ui, (s) => s.style);
   // The selected elements; kept while only their places change (a drag does not render the panel).
   const els = useDocSelect(
      board,
      useCallback(
         (doc: CanvasDoc) => {
            if (!selection.length) return [];
            const sel = new Set(selection);
            return doc.elements.filter((e) => sel.has(e.id));
         },
         [selection],
      ),
      sameLooks,
   );
   const none = els.length === 0;
   const types = new Set(els.map((e) => e.type));
   const has = (...t: CanvasElement["type"][]) => none || t.some((x) => types.has(x));
   const pick = (key: keyof StyleDefaults | "bend") =>
      none ? (key === "bend" ? undefined : defaults[key]) : common(els, key);
   const apply = (p: StylePatch) => board.applyStyle(p);
   const arrange = useArrangeable(board, selection);
   const styled = none || has("rect", "ellipse", "text", "arrow", "brace", "icon", "frame");
   if (depLine || (!styled && !arrange.align)) return null;

   return (
      <div
         ref={clearRef}
         className={cn(
            PANEL,
            "absolute right-[calc(0.75rem+var(--cv-chat-right,0px))] z-[12] flex flex-col gap-3",
            // Below the toolbar's row when beside it would touch; scrolls when the board is short.
            low ? "top-[3.75rem] max-h-[calc(100%-7.5rem)]" : "top-3 max-h-[calc(100%-4.5rem)]",
            collapsed ? "w-auto p-1" : "w-52 p-3 pt-1",
         )}
      >
         <button
            type="button"
            aria-expanded={!collapsed}
            onClick={() => collapsedPref.set(!collapsed)}
            className={cn(
               "-mx-1 flex items-center gap-2 rounded-md px-1 py-1 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground",
               collapsed && "mx-0 px-2",
            )}
         >
            {collapsed && (
               <span
                  className="size-3 shrink-0 rounded-full"
                  style={{
                     background: strokeColor((pick("color") as ColorName | undefined) ?? "white"),
                  }}
               />
            )}
            <span className="flex-1 truncate">
               {collapsed ? "Style" : none ? "Style for new elements" : `${els.length} selected`}
            </span>
            <ChevronDown
               className={cn("size-3.5 shrink-0 transition-transform", collapsed && "-rotate-90")}
            />
         </button>
         {!collapsed && (
            <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
               {arrange.align && (
                  <>
                     <Row label="Align">
                        <ActionRow board={board} actions={ALIGN_ACTIONS} />
                     </Row>
                     {arrange.distribute && (
                        <Row label="Distribute">
                           <ActionRow board={board} actions={DISTRIBUTE_ACTIONS} />
                        </Row>
                     )}
                     {styled && <div className="h-px shrink-0 bg-border" />}
                  </>
               )}
               {styled && (
                  <Row label="Color">
                     <ToggleGroup
                        type="single"
                        aria-label="Color"
                        value={pick("color") ?? ""}
                        onValueChange={(v) => {
                           if (v) apply({ color: v as ColorName });
                        }}
                        className="grid h-auto grid-cols-5 gap-1 rounded-none border-0 bg-transparent p-0"
                     >
                        {COLORS.map((c) => (
                           <Tooltip key={c} content={COLOR_LABEL[c]}>
                              <ToggleGroupItem
                                 value={c}
                                 aria-label={COLOR_LABEL[c]}
                                 className="size-8 rounded-md px-0 aria-checked:bg-accent"
                              >
                                 <span
                                    className="size-4 rounded-full"
                                    style={{ background: strokeColor(c) }}
                                 />
                              </ToggleGroupItem>
                           </Tooltip>
                        ))}
                     </ToggleGroup>
                  </Row>
               )}
               {has("rect", "ellipse", "frame") && (
                  <Row label="Fill">
                     <Seg
                        label="Fill"
                        value={pick("fill")}
                        options={[
                           ["none", "None"],
                           ["semi", "Semi"],
                           ["solid", "Solid"],
                        ]}
                        onPick={(fill) => apply({ fill })}
                     />
                  </Row>
               )}
               {has("rect", "ellipse", "arrow", "brace", "icon") && (
                  <Row label="Stroke">
                     <Seg
                        label="Stroke"
                        value={pick("strokeWidth")}
                        options={SIZE_OPTIONS}
                        onPick={(strokeWidth) => apply({ strokeWidth })}
                     />
                  </Row>
               )}
               {has("rect", "ellipse", "text", "brace", "icon") && (
                  <Row label="Font size">
                     <Seg
                        label="Font size"
                        value={pick("size")}
                        options={SIZE_OPTIONS}
                        onPick={(size) => apply({ size })}
                     />
                  </Row>
               )}
               {!none && has("brace") && (
                  <Row label="Facing">
                     <IconSeg
                        label="Facing"
                        value={shared(els, (e) => (e.type === "brace" ? e.facing : undefined))}
                        options={FACING_OPTIONS}
                        onPick={(facing) => board.setFields(["brace"], { facing })}
                     />
                  </Row>
               )}
               {!none && has("brace", "icon") && (
                  <Row label="Label">
                     <IconSeg
                        label="Label"
                        value={shared(els, (e) =>
                           e.type === "brace" || e.type === "icon" ? labelAtOf(e) : undefined,
                        )}
                        options={LABEL_AT_OPTIONS}
                        onPick={(labelAt) => board.setFields(["brace", "icon"], { labelAt })}
                     />
                  </Row>
               )}
               {!none && has("icon") && <IconButton board={board} els={els} />}
               {!none && els.some((e) => textFieldOf(e)) && (
                  <Row label="Text">
                     <TextMarks board={board} els={els} disabled={editing} />
                  </Row>
               )}
               {has("text") && (
                  <>
                     {/* New elements: the default weight. A selected text's bold is the Text row's. */}
                     {none && (
                        <Row label="Weight">
                           <Seg
                              label="Weight"
                              value={pick("weight")}
                              options={[
                                 ["normal", "Regular"],
                                 ["bold", <b key="b">Bold</b>],
                              ]}
                              onPick={(weight) => apply({ weight })}
                           />
                        </Row>
                     )}
                     <Row label="Text align">
                        <Seg
                           label="Text align"
                           value={pick("align")}
                           options={[
                              ["start", "Left"],
                              ["middle", "Center"],
                              ["end", "Right"],
                           ]}
                           onPick={(align) => apply({ align })}
                        />
                     </Row>
                  </>
               )}
               {has("arrow") && (
                  <>
                     {!none && (
                        <Row label="Line">
                           <Seg
                              label="Line"
                              value={pick("bend")}
                              options={[
                                 ["straight", "Straight"],
                                 ["curved", "Curved"],
                                 ["step", "Step"],
                              ]}
                              onPick={(v) =>
                                 apply(
                                    v === "step"
                                       ? { route: "step", bend: 0 }
                                       : { route: "line", bend: v === "straight" ? 0 : 60 },
                                 )
                              }
                           />
                        </Row>
                     )}
                     <Row label="Heads">
                        <Seg<Heads>
                           label="Heads"
                           value={pick("heads")}
                           options={[
                              ["none", "None"],
                              ["start", "←"],
                              ["end", "→"],
                              ["both", "↔"],
                           ]}
                           onPick={(heads) => apply({ heads })}
                        />
                     </Row>
                  </>
               )}
            </div>
         )}
      </div>
   );
});
