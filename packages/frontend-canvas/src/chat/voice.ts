import type { PromptVoice } from "@harness/frontend-kit/prompt";

/** Voice input in the canvas's prompt boxes (ADR 0047). Constant objects: the prompt box keeps its hold-key listener. */
export const CANVAS_VOICE: PromptVoice = { surface: "canvas" };
/** The Master Chat's prompt box: it gets the hold key while no other box has focus. */
export const CANVAS_MAIN_VOICE: PromptVoice = { surface: "canvas", main: true };
