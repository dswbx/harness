import type { CanvasElement, Facing, LabelAt } from "./schema";

// The curly brace: its path and where its label sits. Pure, so the View and tests share it.

/** The deepest a brace gets (px, across its span): long braces stay slim. */
export const BRACE_DEPTH = 24;

/** How deep a brace is drawn in a box: the short side, up to `BRACE_DEPTH`. */
export function braceDepth(facing: Facing, w: number, h: number): number {
   const across = facing === "left" || facing === "right" ? w : h;
   return Math.min(across, BRACE_DEPTH);
}

/** The side of the box a facing points to, as a label place. */
export const FACING_SIDE: Record<Facing, Exclude<LabelAt, "center">> = {
   left: "left",
   right: "right",
   up: "top",
   down: "bottom",
};

/** The facing a drag of `w`×`h` gets: taller than wide: right, else down. */
export const facingOfBox = (w: number, h: number): Facing => (h > w ? "right" : "down");

/**
 * The facing of a brace drawn by a drag from `a` to `b`: a tall one points its tip the way the drag
 * went across (right to left gives `{`), a wide one the way it went up or down.
 */
export function facingOfDrag(a: { x: number; y: number }, b: { x: number; y: number }): Facing {
   const w = Math.abs(b.x - a.x);
   const h = Math.abs(b.y - a.y);
   if (h > w) return b.x < a.x ? "left" : "right";
   return b.y < a.y ? "up" : "down";
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * The SVG path of a brace of stroke width `sw` inside the box `w`×`h`: a bracket across the box's
 * span, flush with the `facing` side, its tip on that side's middle. Drawn in local coordinates (`u`
 * along the span, `v` across, the tip at the largest `v`) and mapped to the box.
 */
export function bracePath(facing: Facing, w: number, h: number, sw: number): string {
   const horizontal = facing === "up" || facing === "down";
   const span = horizontal ? w : h;
   const depth = braceDepth(facing, w, h);
   const L = Math.max(0, span - sw);
   const D = Math.max(0, depth - sw);
   const m = sw / 2;
   // Curve radius: half the depth, and at most a quarter of the span.
   const r = Math.min(D / 2, L / 4);
   const map = (u: number, v: number): [number, number] => {
      const uu = m + u;
      const vv = m + v;
      switch (facing) {
         case "right":
            return [w - depth + vv, uu];
         case "left":
            return [depth - vv, uu];
         case "down":
            return [uu, h - depth + vv];
         case "up":
            return [uu, depth - vv];
      }
   };
   const p = (u: number, v: number) => map(u, v).map(r2).join(" ");
   const c = L / 2;
   return [
      `M ${p(0, 0)}`,
      `Q ${p(0, D / 2)} ${p(r, D / 2)}`,
      `L ${p(c - r, D / 2)}`,
      `Q ${p(c, D / 2)} ${p(c, D)}`,
      `Q ${p(c, D / 2)} ${p(c + r, D / 2)}`,
      `L ${p(L - r, D / 2)}`,
      `Q ${p(L, D / 2)} ${p(L, 0)}`,
   ].join(" ");
}

/** Where a label sits: the element's own `labelAt`, else its default (brace: the tip's side, icon: below). */
export function labelAtOf(el: Extract<CanvasElement, { type: "brace" | "icon" }>): LabelAt {
   return el.labelAt ?? (el.type === "brace" ? FACING_SIDE[el.facing] : "bottom");
}
