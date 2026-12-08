/** Floating board panels (toolbar, style panel, zoom bar): a card above the board. */
export const PANEL =
   "pointer-events-auto rounded-xl border bg-card text-card-foreground shadow-overlay";

/** The task panel's width (px), at the board's right (left of the Master Chat when that docks right). */
export const TASK_SIDE_W = 440;

/** Room around the elements on a fit: clear of the toolbar (top) and the style panel (right). */
export const FIT_PADDING = { top: "72px", right: "240px", bottom: "64px", left: "48px" } as const;
/** A fit zooms in no further than this: a small board stays at a readable size. */
export const FIT_MAX_ZOOM = 2;

/** Toolbar and zoom row: their height and their distance from the board's edge (`top-3`, `bottom-3`), px. */
const CHROME_H = 42;
const CHROME_EDGE = 12;
/** Room between the board's chrome and an open subcanvas window, px. */
const WINDOW_GAP = 12;
/** The bar above an open subcanvas window (Board › name, close), px. */
export const SUBCANVAS_BAR = 32;
/**
 * Where an open subcanvas window sits in the board (px from each side): clear of the toolbar and its
 * bar above, and of the zoom row below. The right side also leaves room for a side chat docked
 * right (`--cv-chat-right`).
 */
export const SUBCANVAS_INSET = {
   x: 40,
   top: CHROME_EDGE + CHROME_H + WINDOW_GAP + SUBCANVAS_BAR,
   bottom: CHROME_EDGE + CHROME_H + WINDOW_GAP,
} as const;
