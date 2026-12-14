import type { CSSProperties } from "react";
import { type ColorName, type Fill, ICON_STROKE, iconPaint, type Size, styleOf } from "../doc/look";
import type { IconShape } from "../doc/schema";
import {
   iconInline,
   iconOffset,
   iconSizes,
   type ShapeElement,
   shapeIconOf,
} from "../doc/shapeIcon";
import { IconGlyph } from "./IconGlyph";

/**
 * A Lucide icon on its shape (none: the bare glyph; a circle or rounded square, filled by `fill`),
 * in a square of side `box`. Used by icon elements and by the icons of rects and ellipses.
 */
export function IconMark({
   name,
   color,
   shape,
   fill,
   box,
   glyph,
   strokeWidth,
   style,
}: {
   name: string;
   color: ColorName;
   shape: IconShape;
   fill: Fill;
   box: number;
   glyph: number;
   strokeWidth: Size;
   style?: CSSProperties;
}) {
   const paint = iconPaint(color, shape, fill);
   const stroke = ICON_STROKE[strokeWidth];
   return (
      <span
         aria-hidden
         className="pointer-events-none flex shrink-0 items-center justify-center"
         style={{
            width: box,
            height: box,
            boxSizing: "border-box",
            borderRadius: shape === "circle" ? "50%" : shape === "square" ? box * 0.24 : 0,
            background: paint.background,
            // The ring is as thick as the glyph's lines.
            border: paint.ring
               ? `${Math.max(1, (stroke * glyph) / 24)}px solid ${paint.glyph}`
               : undefined,
            ...style,
         }}
      >
         <IconGlyph name={name} size={glyph} color={paint.glyph} stroke={stroke} />
      </span>
   );
}

/** The icon of a rect or ellipse, sized from its label size. */
function ShapeIconMark({ el, style }: { el: ShapeElement; style?: CSSProperties }) {
   const icon = shapeIconOf(el);
   if (!icon) return null;
   const st = styleOf(el);
   const { box, glyph } = iconSizes(st.size, icon.shape);
   return (
      <IconMark
         name={icon.name}
         color={st.color}
         shape={icon.shape}
         fill={icon.fill}
         box={box}
         glyph={glyph}
         strokeWidth={st.strokeWidth}
         style={style}
      />
   );
}

/** A shape's icon in its label's line (the label box lays it out), or nothing. */
export function InlineShapeIcon({ el }: { el: ShapeElement }) {
   return iconInline(el) ? <ShapeIconMark el={el} /> : null;
}

/** A shape's icon at its anchor (not in the label's line): placed in the node, or nothing. */
export function PlacedShapeIcon({ el }: { el: ShapeElement }) {
   const icon = shapeIconOf(el);
   if (!icon || iconInline(el, icon)) return null;
   const { box } = iconSizes(styleOf(el).size, icon.shape);
   const at = iconOffset(el, icon, box);
   return <ShapeIconMark el={el} style={{ position: "absolute", left: at.x, top: at.y }} />;
}
