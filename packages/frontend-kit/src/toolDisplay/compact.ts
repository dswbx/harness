import { createContext } from "react";

/**
 * Tool calls in a small floating window (a canvas side chat, the Quick overlay, an inline chat):
 * smaller lines, a finished group's summary without counts, and a running group shows only its
 * current step until it is opened. Put `COMPACT_STEPS_CLASS` on an element around the list too: it
 * sets the sizes (`@harness/ui` styles).
 */
export const CompactSteps = createContext(false);
export const COMPACT_STEPS_CLASS = "trace-compact";
