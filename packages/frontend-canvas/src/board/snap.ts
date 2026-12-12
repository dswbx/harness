// Snapping to the grid: pure helpers. `g` is the grid size, null when snapping is off.

export const snapV = (v: number, g: number | null): number => (g ? Math.round(v / g) * g : v);

export const snapPoint = <P extends { x: number; y: number }>(p: P, g: number | null): P =>
   g ? { ...p, x: snapV(p.x, g), y: snapV(p.y, g) } : p;

/** A span `x..x+w` with both edges on the grid, at least one cell long. */
export function snapSpan(x: number, w: number, g: number | null): { x: number; w: number } {
   if (!g) return { x, w };
   const x0 = snapV(x, g);
   return { x: x0, w: Math.max(g, snapV(x + w, g) - x0) };
}
