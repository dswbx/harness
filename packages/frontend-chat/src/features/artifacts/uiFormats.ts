import {
   type ExportFormat,
   rowsToCsv,
   tableFormats,
   textFile,
} from "@harness/frontend-kit/artifacts";
import type { RawNode } from "../renderUi/tools";

const cellOf = (c: unknown): string =>
   c && typeof c === "object" ? String((c as { text?: unknown }).text ?? "") : String(c ?? "");

/** What a render_ui tree can also be downloaded as, besides an image: by its root (the data, when it has plain data). */
export function uiFormats(name: string, root: RawNode): ExportFormat[] {
   const p = root.props ?? {};
   if (root.type === "Html" && typeof p.html === "string")
      return [{ label: "HTML", file: `${name}.html`, blob: textFile(p.html, "text/html") }];
   if (root.type === "Table" && Array.isArray(p.columns) && Array.isArray(p.rows)) {
      const rows = (p.rows as unknown[]).map((r) =>
         (Array.isArray(r) ? r : ((r as { cells?: unknown[] })?.cells ?? [])).map(cellOf),
      );
      return tableFormats(name, [(p.columns as unknown[]).map(String), ...rows]);
   }
   if (root.type === "Chart" && Array.isArray(p.data) && typeof p.x === "string") {
      const series = Array.isArray(p.series) ? (p.series as { key: string }[]) : [];
      const keys = [p.x, ...series.map((s) => s.key)];
      const rows = (p.data as Record<string, unknown>[]).map((d) => keys.map((k) => cellOf(d[k])));
      return [
         {
            label: "CSV data",
            file: `${name}.csv`,
            blob: textFile(rowsToCsv([keys, ...rows]), "text/csv"),
         },
      ];
   }
   return [];
}

/** Downloads of a Shared Artifact's content (ADR 0024), besides its picture: the file, or a tree's own formats. */
export function sharedFormats(
   name: string,
   kind: "md" | "html" | "ui",
   content: string,
   root: RawNode | null,
): ExportFormat[] {
   if (kind === "md")
      return [{ label: "Markdown", file: `${name}.md`, blob: textFile(content, "text/markdown") }];
   if (kind === "html")
      return [{ label: "HTML", file: `${name}.html`, blob: textFile(content, "text/html") }];
   return root ? uiFormats(name, root) : [];
}
