// The kit's voice input API: `@harness/frontend-kit/voice` (ADR 0044). Kit files import each other by relative path, never by package name.
// The prompt box takes voice through its `voice` prop (`@harness/frontend-kit/prompt`).
export {
   type ActionInput,
   type ActionSource,
   type HotwordSource,
   recordAction,
   recordingActions,
   registerActionSource,
   registerHotwords,
   shortText,
   useActionSource,
   useHotwords,
   watchHover,
} from "./actions";
export {
   refreshVoice,
   setVoiceHost,
   useVoiceAvailability,
   type VoiceAvailability,
   type VoiceHost,
} from "./availability";
export { audioMsToPerf, type ClockState, perfToAudioMs } from "./clock";
export { parseHoldKey } from "./holdKey";
export { MicButton } from "./MicButton";
export type { VoicePhase, VoiceResult } from "./model";
export { useVoice, type VoiceCapture, type VoiceController } from "./useVoice";
export { debugReference, VoiceChip } from "./VoiceChip";
