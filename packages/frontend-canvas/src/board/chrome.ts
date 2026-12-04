/** Floating board panels (toolbar, style panel, zoom bar): a card above the board. */
export const PANEL =
   "pointer-events-auto rounded-xl border bg-card text-card-foreground shadow-overlay";

/** The task panel's width (px), at the board's right (left of the Master Chat when that docks right). */
export const TASK_SIDE_W = 440;

/** Room around the elements on a fit: clear of the toolbar (top) and the style panel (right). */
export const FIT_PADDING = { top: "72px", right: "240px", bottom: "64px", left: "48px" } as const;
/** A fit zooms in no further than this: a small board stays at a readable size. */
export const FIT_MAX_ZOOM = 2;
