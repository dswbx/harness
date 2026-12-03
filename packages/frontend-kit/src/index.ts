// The code Frontends share (ADR 0033). Kit files import each other by relative path, never through this entry.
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
export { CommentCount, DiffViewer, type FileContents } from "./changes/DiffViewer";
export { diffLines, type FilePatch, splitPatch } from "./changes/diff";
export { ArchivedNotice } from "./conversation/ArchivedNotice";
export { Row, type TranscriptSlots } from "./conversation/Row";
export { ScrollUnder } from "./conversation/ScrollUnder";
export { sendReplyToMain } from "./conversation/sendReplyToMain";
export { Transcript, TranscriptList, useThreadRows } from "./conversation/Transcript";
export {
   type InlineView,
   type InlineViews,
   stabilizeRows,
   threadRows,
   threadRowsOf,
} from "./conversation/threadRows";
export { Working } from "./conversation/Working";
export {
   FilePreview,
   type FileReader,
   FileRefProvider,
   FileViewProvider,
   LockedNotice,
   ScopeBadge,
   useFileRefs,
} from "./files/FileRef";
export {
   type FileRef,
   fileRefKey,
   lineLabel,
   linkFileRef,
   parseFileRef,
   refWindow,
} from "./files/fileRefs";
export { ImageDialog } from "./lib/ImageDialog";
export { cachedImage, cachedImageNow } from "./lib/imageCache";
export { localPref } from "./lib/localPref";
export { lru } from "./lib/lru";
export { OpenInstructions } from "./lib/OpenInstructions";
export { OpenSession } from "./lib/OpenSession";
export { OpenTerminal } from "./lib/openTerminal";
export { plural } from "./lib/plural";
export { describeRange, findQuote, type TextQuote } from "./lib/textQuote";
export { useCodeFontSize } from "./lib/theme";
export { formatDuration, formatRelativeTime, fullMessageTime, useNow } from "./lib/time";
export { AnsiText } from "./markdown/AnsiText";
export {
   CopyButton,
   Frame,
   setWrapCode,
   useWrapCode,
   WRAP,
   WrapButton,
} from "./markdown/CodeBlock";
export { Expandable, InExpanded, ShareBlock } from "./markdown/Expandable";
export { Highlighted } from "./markdown/Highlighted";
export { highlightLines, languageOf, type Run } from "./markdown/highlight";
export { InlineMarkdown } from "./markdown/InlineMarkdown";
export { setGuessInlineCode, useGuessInlineCode } from "./markdown/inlineCode";
export { Markdown } from "./markdown/Markdown";
export { PlanActions } from "./plan/PlanActions";
export { approvedMeta } from "./plan/PlanNote";
export { defaultApproveOption, planToAutoOpen } from "./plan/plans";
export { fromFile } from "./prompt/attachments";
export {
   clearDraft,
   getDraft,
   getDraftAttachments,
   setDraft,
   updateDraftAttachments,
} from "./prompt/drafts";
export { pickZone, registerDropTarget, registerDropZone } from "./prompt/fileDropTargets";
export { MarkdownEditor } from "./prompt/MarkdownEditor";
export { PromptBox, type PromptBoxHandle } from "./prompt/PromptBox";
export { PromptEditor, type PromptEditorHandle } from "./prompt/PromptEditor";
export { PendingRow } from "./prompt/pending/PendingRow";
export {
   getPendingMessages,
   hasArrived,
   type PendingMessage,
   usePendingMessages,
   useSlow,
} from "./prompt/pendingMessages";
export { sendFirstMessage, startSideThreadWith } from "./prompt/startSideThread";
export { deliverPending } from "./prompt/usePendingSend";
export { PrRefProvider, usePrRefs } from "./prRefs/prRefs";
export { prStateVisual } from "./prRefs/prState";
export { QUOTABLE, quotableAttrs } from "./review/quotable";
export { CommentForm, CommentList } from "./review/ReviewCommentWidgets";
export {
   activeCommentsOn,
   addReviewComment,
   composerKey,
   fileViewComments,
   getReviewComments,
   lineCommentIds,
   setQuotes,
   setReviewComments,
} from "./review/reviewComments";
export { groupConfigOptions } from "./state/configGroups";
export {
   createReducer,
   type Item,
   initialState,
   type PanelEdits,
   type PlanEntry,
   permissionTitle,
   type ThreadState,
   type ToolDecoder,
} from "./state/reducer";
export { parseReviewComments, withReviewComments } from "./state/reviewCommentText";
export { threadState } from "./state/threads";
export type { DecodedRenderUi, PromptThreadState } from "./state/types";
export { type ThreadReducer, useSessionLog } from "./state/useSessionLog";
export { waitsForUser } from "./state/waiting";
export { FIELD_CHIP, META_CHIP } from "./tasks/chips";
export { OpenTask } from "./tasks/openTask";
export { PRIORITY_LABEL, PriorityIcon, PriorityMenu } from "./tasks/PriorityMenu";
export {
   COLORED_STATUSES,
   STATUS_COLOR,
   STATUS_LABEL,
   StatusIcon,
   StatusMenu,
} from "./tasks/StatusMenu";
export { TerminalView } from "./terminal/TerminalBody";
export { setOptionIsMeta, useOptionIsMeta } from "./terminal/terminalOptions";
export type { TerminalApi, TerminalHandle, TerminalViewProps } from "./terminal/types";
export type { ThreadSubagent } from "./toolDisplay";
export { Diff } from "./toolDisplay/blocks";
export { CodeFrame } from "./toolDisplay/CodeFrame";
export { placeSteps } from "./toolDisplay/group";
export { OpenStep, type OpenStepRequest } from "./toolDisplay/openStep";
