import type { PromptVoice } from "@harness/frontend-kit/prompt";

/** Voice input in the chat's prompt boxes (ADR 0044). Constant objects: the prompt box keeps its hold-key listener. */
export const CHAT_VOICE: PromptVoice = { surface: "chat" };
/** The Main Thread's prompt box: it gets the hold key while no other box has focus. */
export const CHAT_MAIN_VOICE: PromptVoice = { surface: "chat", main: true };
