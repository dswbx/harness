import { lazy } from "react";

/**
 * A Terminal tab's xterm without a panel (`TerminalViewProps`). Lazy: xterm.js stays out of the main
 * chunk until a Terminal is first shown. Render it inside a `Suspense`.
 */
export const TerminalView = lazy(() => import("./TerminalView"));
