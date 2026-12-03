// The kit's files API: `@harness/frontend-kit/files` (ADR 0033). Kit files import each other by relative path, never by package name.
export {
   FilePreview,
   type FileReader,
   FileRefProvider,
   FileViewProvider,
   LockedNotice,
   ScopeBadge,
   useFileRefs,
} from "./FileRef";
export {
   type FileRef,
   fileRefKey,
   lineLabel,
   linkFileRef,
   parseFileRef,
   refWindow,
} from "./fileRefs";
