// The kit's changes API: `@harness/frontend-kit/changes` (ADR 0033). Kit files import each other by relative path, never by package name.
export { CommentCount, DiffViewer, type FileContents, LineCounts } from "./DiffViewer";
export { diffLines, type FilePatch, splitPatch } from "./diff";
export { FileMenu, FileRow } from "./FileRow";
export {
   ALL,
   ALL_CHANGES,
   type DiffScope,
   selectionScope,
   toggleSelection,
   UNCOMMITTED,
   WIP,
} from "./scope";
export { useCommits } from "./useCommits";
export { type DiffState, useDiff } from "./useDiff";
export {
   fingerprint,
   isViewed,
   parseViewed,
   setViewed,
   type Viewed,
   viewedStore,
} from "./viewed";
