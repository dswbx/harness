// The kit's lib API: `@harness/frontend-kit/lib` (ADR 0033). Kit files import each other by relative path, never by package name.
export { hashText } from "./hash";
export { ImageDialog } from "./ImageDialog";
export { cachedImage, cachedImageNow } from "./imageCache";
export { localPref } from "./localPref";
export { lru } from "./lru";
export { OpenInstructions } from "./OpenInstructions";
export { OpenSession } from "./OpenSession";
export { OpenTerminal } from "./openTerminal";
export { plural } from "./plural";
export { describeRange, findQuote, type TextQuote } from "./textQuote";
export { useCodeFontSize } from "./theme";
export { formatDuration, formatRelativeTime, fullMessageTime, useNow } from "./time";
