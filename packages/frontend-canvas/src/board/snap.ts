// Snapping to the grid: pure helpers. `g` is the grid size, null when snapping is off.

export const snapV = (v: number, g: number | null): number => (g ? Math.round(v / g) * g : v);

export const snapPoint = <P extends { x: number; y: number }>(p: P, g: number | null): P =>
   g ? { ...p, x: snapV(p.x, g), y: snapV(p.y, g) } : p;
