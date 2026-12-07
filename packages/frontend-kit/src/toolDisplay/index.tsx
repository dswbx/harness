// The kit's toolDisplay API: `@harness/frontend-kit/toolDisplay` (ADR 0033). Kit files import each other by relative path, never by package name.
import type { SessionApi } from "@harness/api";
import type { Approval, Step, ThreadSubagent } from "./group";

export type {
   Approval,
   Step,
   ThreadSubagent,
   ToolGroup,
} from "./group";

export type ToolGroupProps = {
   steps: Step[];
   /** Calls a subagent made, by the id of the call that started it. */
   subagents: Map<string, ThreadSubagent>;
   /** A Turn is running: unfinished calls are in flight (Agents often keep them `pending` until done). */
   active: boolean;
   /** The group is the Thread's last row while a Turn runs: its last thought is still streaming. */
   streaming?: boolean;
   /** Pending step approvals of the group: shown after its steps, with their answers. */
   approvals?: Approval[];
   /** For the approvals' answers. */
   api?: SessionApi;
};
export { Diff } from "./blocks";
export { CodeFrame } from "./CodeFrame";
export { COMPACT_STEPS_CLASS, CompactSteps } from "./compact";
export { placeSteps } from "./group";
export { OpenStep, type OpenStepRequest } from "./openStep";
