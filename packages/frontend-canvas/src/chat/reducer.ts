import { createReducer } from "@harness/frontend-kit/state";

/**
 * The canvas Frontend's fold of the Session Log. It decodes no Frontend Tool input for rows (chat's
 * `render_ui` has none here). Module-level: the fold cache keys on it.
 */
export const canvasReducer = createReducer({ decodeTool: () => null });
