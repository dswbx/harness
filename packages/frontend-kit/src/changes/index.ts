// The kit's changes API: `@harness/frontend-kit/changes` (ADR 0033). Kit files import each other by relative path, never by package name.
export { CommentCount, DiffViewer, type FileContents, LineCounts } from "./DiffViewer";
export { diffLines, type FilePatch, splitPatch } from "./diff";
