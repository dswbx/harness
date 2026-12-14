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
import { Shapes, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Board } from "../board/board";
import { styleOf } from "../doc/look";
import {
   type CanvasElement,
   ICON_ANCHORS,
   type IconAnchor,
   type IconPlace,
   type IconShape,
} from "../doc/schema";
import { alignOfSpot, labelSpot, type ShapeElement, shapeIconOf } from "../doc/shapeIcon";
import { IconGlyph } from "../elements/IconGlyph";
import { IconPicker } from "./IconPicker";
import { Row, Seg } from "./panelParts";

// The style panel's rows for a rect's or ellipse's label place and icon, and an icon's shape and fill.

const SPOT_LABEL: Record<IconAnchor, string> = {
   "top-left": "Top left",
   top: "Top",
   "top-right": "Top right",
   left: "Left",
   center: "Center",
   right: "Right",
   "bottom-left": "Bottom left",
   bottom: "Bottom",
   "bottom-right": "Bottom right",
};

const SHAPE_OPTIONS: [IconShape, string][] = [
   ["none", "None"],
   ["circle", "Circle"],
   ["square", "Square"],
];
const FILL_OPTIONS: [string, string][] = [
   ["none", "None"],
   ["semi", "Semi"],
   ["solid", "Solid"],
];
const PLACE_OPTIONS: [IconPlace, string][] = [
   ["inside", "Inside"],
   ["edge", "Edge"],
   ["outside", "Outside"],
];

/** The value the elements share, or undefined when it is mixed. */
function shared<E>(els: E[], pick: (e: E) => string | undefined): string | undefined {
   const vals = new Set(els.map(pick));
   return vals.size === 1 ? [...vals][0] : undefined;
}

/**
 * The 9 spots of a box as one choice: a label's place (`mark` bar) or an icon's anchor (dot). Shaped
 * like the segmented rows: a muted track, the chosen spot lighter.
 */
function SpotGrid({
   label,
   value,
   mark,
   onPick,
   className,
}: {
   label: string;
   value: string | undefined;
   mark: "bar" | "dot";
   onPick: (v: IconAnchor) => void;
   className?: string;
}) {
   return (
      <ToggleGroup
         type="single"
         aria-label={label}
         value={value ?? ""}
         onValueChange={(v) => {
            if (v) onPick(v as IconAnchor);
         }}
         className={cn("grid h-[74px] grid-cols-3 grid-rows-3 gap-0.5 rounded-lg p-0.5", className)}
      >
         {ICON_ANCHORS.map((spot) => (
            <Tooltip key={spot} content={SPOT_LABEL[spot]}>
               <ToggleGroupItem
                  value={spot}
                  aria-label={`${label}: ${SPOT_LABEL[spot]}`}
                  className="group h-full rounded-md px-0 aria-checked:bg-background aria-checked:shadow-sm dark:aria-checked:bg-accent"
               >
                  <span
                     className={cn(
                        "rounded-full bg-muted-foreground/45 group-aria-checked:bg-foreground",
                        mark === "bar" ? "h-[3px] w-3.5" : "size-1.5",
                     )}
                  />
               </ToggleGroupItem>
            </Tooltip>
         ))}
      </ToggleGroup>
   );
}

/** A button that opens the icon picker left of the panel; `onPick` gets the chosen name. */
function PickIcon({
   current,
   onPick,
   children,
   className,
}: {
   current?: string;
   onPick: (name: string) => void;
   children: ReactNode;
   className?: string;
}) {
   const [open, setOpen] = useState(false);
   return (
      <Popover open={open} onOpenChange={setOpen}>
         <PopoverTrigger asChild>
            <Button
               variant="outline"
               size="sm"
               className={cn("justify-start gap-2 aria-expanded:bg-accent", className)}
            >
               {children}
            </Button>
         </PopoverTrigger>
         <PopoverContent side="left" align="start" className="w-auto p-2">
            <IconPicker
               current={current}
               onPick={(n) => {
                  onPick(n);
                  setOpen(false);
               }}
            />
         </PopoverContent>
      </Popover>
   );
}

const isShape = (e: CanvasElement): e is ShapeElement => e.type === "rect" || e.type === "ellipse";
const SHAPES = ["rect", "ellipse"] as const;

/** Rects and ellipses: where the label sits in the box (3×3). */
export function ShapeLabelRow({ board, els }: { board: Board; els: CanvasElement[] }) {
   const shapes = els.filter(isShape);
   if (!shapes.length) return null;
   return (
      <Row label="Label">
         <SpotGrid
            label="Label position"
            mark="bar"
            value={shared(shapes, labelSpot)}
            onPick={(spot) => board.setFields(SHAPES, alignOfSpot(spot))}
         />
      </Row>
   );
}

/**
 * Rects and ellipses: their icon. Without one, only "Add icon"; with one, the icon (change,
 * remove), its anchor and placement, its shape and fill.
 */
export function ShapeIconRows({ board, els }: { board: Board; els: CanvasElement[] }) {
   const shapes = els.filter(isShape);
   if (!shapes.length) return null;
   const icons = shapes.flatMap((e) => shapeIconOf(e) ?? []);
   const name = shared(icons, (i) => i.name);
   const at = shared(icons, (i) => i.at);
   const shape = shared(icons, (i) => i.shape);
   const setIcon = (icon: string) => board.setFields(SHAPES, { icon });
   return (
      <>
         <div className="h-px shrink-0 bg-border" />
         {icons.length === 0 ? (
            <PickIcon onPick={setIcon} className="w-full">
               <Shapes className="size-4" />
               Add icon
            </PickIcon>
         ) : (
            <>
               <Row label="Icon">
                  <div className="flex gap-1.5">
                     <PickIcon current={name} onPick={setIcon} className="min-w-0 flex-1">
                        {name ? (
                           <IconGlyph name={name} size={16} color="currentColor" stroke={2} />
                        ) : (
                           <Shapes className="size-4" />
                        )}
                        <span className="truncate">{name ?? "Mixed"}</span>
                     </PickIcon>
                     <Tooltip content="Remove icon">
                        <Button
                           variant="outline"
                           size="sm"
                           aria-label="Remove icon"
                           onClick={board.removeShapeIcons}
                           className="w-8 px-0 text-muted-foreground"
                        >
                           <X className="size-3.5" />
                        </Button>
                     </Tooltip>
                  </div>
               </Row>
               <Row label="Position">
                  <div className="flex gap-1.5">
                     <SpotGrid
                        label="Icon position"
                        mark="dot"
                        value={at}
                        onPick={(iconAt) => board.setFields(SHAPES, { iconAt })}
                        className="flex-1"
                     />
                     {/* At the center an icon is always inside. */}
                     <ToggleGroup
                        type="single"
                        aria-label="Icon placement"
                        value={shared(icons, (i) => i.place) ?? ""}
                        disabled={at === "center"}
                        onValueChange={(v) => {
                           if (v) board.setFields(SHAPES, { iconPlace: v });
                        }}
                        className="flex h-[74px] w-[74px] flex-col items-stretch gap-0.5 rounded-lg"
                     >
                        {PLACE_OPTIONS.map(([v, text]) => (
                           <ToggleGroupItem
                              key={v}
                              value={v}
                              className="flex-1 justify-start rounded-md px-2"
                           >
                              {text}
                           </ToggleGroupItem>
                        ))}
                     </ToggleGroup>
                  </div>
               </Row>
               <IconLookRows
                  shape={shape}
                  fill={shared(icons, (i) => i.fill)}
                  onShape={(iconShape) => board.setFields(SHAPES, { iconShape })}
                  onFill={(iconFill) => board.setFields(SHAPES, { iconFill })}
               />
            </>
         )}
      </>
   );
}

/** Shape and Fill of an icon: the fill is off while there is no shape. */
function IconLookRows({
   shape,
   fill,
   onShape,
   onFill,
}: {
   shape: string | undefined;
   fill: string | undefined;
   onShape: (shape: IconShape) => void;
   onFill: (fill: "none" | "semi" | "solid") => void;
}) {
   return (
      <>
         <Row label="Shape">
            <Seg label="Icon shape" value={shape} options={SHAPE_OPTIONS} onPick={onShape} />
         </Row>
         <Row label="Fill">
            <Seg
               label="Icon fill"
               value={fill}
               options={FILL_OPTIONS as ["none" | "semi" | "solid", string][]}
               onPick={onFill}
               disabled={shape === "none"}
            />
         </Row>
      </>
   );
}

/** Icon elements: what the glyph is drawn on and its fill. */
export function IconShapeRows({ board, els }: { board: Board; els: CanvasElement[] }) {
   const icons = els.filter((e) => e.type === "icon");
   if (!icons.length) return null;
   return (
      <IconLookRows
         shape={shared(icons, (e) => (e.type === "icon" ? (e.shape ?? "none") : undefined))}
         fill={shared(icons, (e) => styleOf(e).fill)}
         onShape={(shape) => board.setFields(["icon"], { shape })}
         onFill={(fill) => board.setStyleFields(["icon"], { fill })}
      />
   );
}

/** The panel's look key for the new fields: the panel draws again when one changes. */
export function shapeIconLook(e: CanvasElement): string {
   if (isShape(e))
      return [e.align, e.valign, e.icon, e.iconAt, e.iconPlace, e.iconShape, e.iconFill].join(",");
   if (e.type === "icon") return `${e.shape ?? ""},${styleOf(e).fill}`;
   return "";
}
