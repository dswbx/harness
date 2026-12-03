import {
   File,
   FileArchive,
   FileAudio,
   FileCode,
   FileImage,
   FileSpreadsheet,
   FileText,
   FileVideo,
} from "lucide-react";
import { formatBytes } from "../doc/files";
import type { CanvasElement } from "../doc/schema";

/** An icon for a file type. */
function iconOf(mime: string, name: string) {
   const ext = name.split(".").pop()?.toLowerCase() ?? "";
   if (mime.startsWith("image/")) return FileImage;
   if (mime.startsWith("video/")) return FileVideo;
   if (mime.startsWith("audio/")) return FileAudio;
   if (mime === "text/csv" || ["xls", "xlsx", "numbers"].includes(ext)) return FileSpreadsheet;
   if (["zip", "gz", "tgz", "tar", "rar", "7z", "dmg"].includes(ext)) return FileArchive;
   if (mime === "application/json" || mime === "text/html") return FileCode;
   if (mime.startsWith("text/") || mime === "application/pdf") return FileText;
   return File;
}

/** A `file` element's look, on the board and in `canvas_view`: icon, name and size. */
export function FileCard({ el }: { el: Extract<CanvasElement, { type: "file" }> }) {
   const Icon = iconOf(el.mime, el.name);
   return (
      <div className="flex h-full w-full items-center gap-3 overflow-hidden rounded-lg border border-border bg-card px-3 text-card-foreground shadow-sm">
         <Icon className="size-6 shrink-0 text-muted-foreground" strokeWidth={1.5} />
         <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium" title={el.name}>
               {el.name}
            </div>
            <div className="text-xs text-muted-foreground">{formatBytes(el.size)}</div>
         </div>
      </div>
   );
}
