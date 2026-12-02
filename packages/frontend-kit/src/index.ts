// The code chat and canvas share (ADR 0033). Kit files import each other by relative path, never through this entry.
export { type Shoot, useCapture } from "./artifacts/Capture";
export { ExportSubmenu, useExport } from "./artifacts/ExportMenu";
export {
   type ExportFormat,
   fileName,
   markdownTableRows,
   mermaidFormats,
   mermaidSvg,
   rowsToCsv,
   tableFormats,
   textFile,
} from "./artifacts/exportFormats";
export { markdownArtifacts, plain } from "./artifacts/markdownArtifacts";
export { dataUrl, svgToPng } from "./artifacts/toPng";
export {
   FilePreview,
   type FileReader,
   FileRefProvider,
   FileViewProvider,
   LockedNotice,
   ScopeBadge,
   useFileRefs,
   useFileView,
} from "./files/FileRef";
export {
   type FileRef,
   fileRefKey,
   lineLabel,
   linkFileRef,
   parseFileRef,
   refWindow,
} from "./files/fileRefs";
export { cachedImage, cachedImageNow } from "./lib/imageCache";
export { localPref } from "./lib/localPref";
export { lru } from "./lib/lru";
export { describeRange, findQuote, type TextQuote } from "./lib/textQuote";
export { useCodeFontSize, useIsDark } from "./lib/theme";
export { formatDuration, formatRelativeTime, fullMessageTime, useNow } from "./lib/time";
export { AnsiText } from "./markdown/AnsiText";
export {
   CopyButton,
   Frame,
   LinkButton,
   setWrapCode,
   useWrapCode,
   WRAP,
   WrapButton,
} from "./markdown/CodeBlock";
export { Expandable, InExpanded, ShareBlock } from "./markdown/Expandable";
export { Highlighted } from "./markdown/Highlighted";
export { highlight, highlightLines, isLanguage, languageOf, type Run } from "./markdown/highlight";
export { InlineMarkdown } from "./markdown/InlineMarkdown";
export { setGuessInlineCode, useGuessInlineCode } from "./markdown/inlineCode";
export { Markdown } from "./markdown/Markdown";
export {
   PrChipView,
   PrRefProvider,
   type PrRefs,
   type RegisterEscape,
   usePrRefs,
} from "./prRefs/prRefs";
export { prStateVisual } from "./prRefs/prState";
export {
   type ConfigGroups,
   chipLabel,
   fastOn,
   groupConfigOptions,
   isToggle,
   toggleKind,
   valueName,
} from "./state/configGroups";
export { planSteps, planTitle } from "./state/planText";
export {
   type BackgroundJobInfo,
   blockText,
   type ChatState,
   type ConfigOption,
   type ContentBlock,
   createReducer,
   type Item,
   initialState,
   type PanelEdits,
   type PlanEntry,
   permissionTitle,
   type SubagentMeta,
   type ToolDecoder,
} from "./state/reducer";
export {
   CORE_ID,
   type DiffComment,
   type FileComment,
   formatReviewComments,
   isLineComment,
   type NewComment,
   parseReviewComments,
   type QuoteComment,
   type ReviewComment,
   withReviewComments,
} from "./state/reviewCommentText";
export { threadState } from "./state/threads";
export type { DecodedRenderUi } from "./state/types";
export { waitsForUser } from "./state/waiting";
