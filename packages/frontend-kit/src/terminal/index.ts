// The kit's terminal API: `@harness/frontend-kit/terminal` (ADR 0033). Kit files import each other by relative path, never by package name.
export { TerminalView } from "./TerminalBody";
export { setOptionIsMeta, useOptionIsMeta } from "./terminalOptions";
export type { TerminalApi, TerminalHandle, TerminalViewProps } from "./types";
