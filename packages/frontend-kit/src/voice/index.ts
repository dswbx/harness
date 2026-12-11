// The kit's voice input API: `@harness/frontend-kit/voice` (ADR 0047). Kit files import each other by relative path, never by package name.
// The prompt box takes voice through its `voice` prop (`@harness/frontend-kit/prompt`).
export {
   type ActionInput,
   type ActionSource,
   recordAction,
   recordingActions,
   shortText,
   useActionSource,
   useHotwords,
   watchHover,
} from "./actions";
export { refreshVoice, setVoiceHost } from "./availability";
export { parseHoldKey } from "./holdKey";
