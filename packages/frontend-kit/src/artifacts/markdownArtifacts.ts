/** Diagrams and tables in Markdown, in order, outside other code fences. */
export function markdownArtifacts(
   text: string,
): { kind: "diagram" | "table"; title: string; sub: string; source: string; index: number }[] {
   const out: {
      kind: "diagram" | "table";
      title: string;
      sub: string;
      source: string;
      index: number;
   }[] = [];
   const lines = text.split("\n");
   const counts = { diagram: 0, table: 0 };
   /** The last line of prose before the artifact names it ("Last 20 CI runs:"). */
   let lastProse = "";
   for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const fence = /^\s*(`{3,}|~{3,})\s*([\w-]*)/.exec(line);
      if (fence) {
         const close = new RegExp(`^\\s*${fence[1]![0]}{${fence[1]!.length},}\\s*$`);
         let j = i + 1;
         while (j < lines.length && !close.test(lines[j]!)) j++;
         if (fence[2] === "mermaid") {
            const source = lines.slice(i + 1, j).join("\n");
            // The diagram type is the first line after an optional `---` front matter block and `%%` comments.
            const body = source.replace(/^\s*---\n[\s\S]*?\n---\s*(\n|$)/, "");
            const first =
               body
                  .split("\n")
                  .map((l) => l.trim())
                  .find((l) => l && !l.startsWith("%%")) ?? "";
            const type = /^(\w[\w-]*)/.exec(first)?.[1] ?? "diagram";
            const title = /^\s*title:\s*(.+)$/m.exec(source)?.[1]?.trim() || lastProse || "Diagram";
            out.push({
               kind: "diagram",
               title,
               sub: `Mermaid · ${type.replace(/Diagram(-v2)?$/, "")}`,
               source,
               index: counts.diagram++,
            });
         }
         i = j;
         lastProse = "";
         continue;
      }
      if (
         /^\s*\|.*\|\s*$/.test(line) &&
         /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "")
      ) {
         let j = i + 2;
         while (j < lines.length && /^\s*\|.*\|\s*$/.test(lines[j]!)) j++;
         const cols = cells(line);
         const rows = j - i - 2;
         out.push({
            kind: "table",
            title: lastProse || cols.join(", ") || "Table",
            sub: `Table · ${cols.length} ${cols.length === 1 ? "column" : "columns"}, ${rows} ${rows === 1 ? "row" : "rows"}`,
            source: lines.slice(i, j).join("\n"),
            index: counts.table++,
         });
         i = j - 1;
         lastProse = "";
         continue;
      }
      const prose = plain(line);
      if (prose) lastProse = prose.length > 80 ? `${prose.slice(0, 79)}…` : prose;
   }
   return out;
}

/** The title of a diagram or table of this Markdown, by its source: the same one the Artifacts panel shows. */
export function markdownTitle(
   text: string,
   kind: "diagram" | "table",
   source: string,
): string | undefined {
   return markdownArtifacts(text).find((m) => m.kind === kind && m.source.trim() === source.trim())
      ?.title;
}

const cells = (row: string) =>
   row
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((c) => plain(c))
      .filter(Boolean);

/** A line as plain text: no list/heading markers, emphasis, code ticks, links or trailing colon. */
export function plain(line: string): string {
   return line
      .replace(/^\s*(#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*_`~]/g, "")
      .trim()
      .replace(/:$/, "")
      .trim();
}
