import { drawMermaid } from "../markdown/drawMermaid";
import { standaloneSvg, svgToPng } from "./toPng";

/** One download: a menu entry and how to make the file. */
export type ExportFormat = { label: string; file: string; blob: () => Promise<Blob> };

/** A table's cells (the header first) as plain text, from its Markdown. */
export function markdownTableRows(md: string): string[][] {
   return md
      .split("\n")
      .map((l) => l.replace(/^\s*(>\s*)*/, "").trim())
      .filter((l, i) => l && i !== 1)
      .map((l) =>
         l
            .replace(/^\||(?<!\\)\|$/g, "")
            .split(/(?<!\\)\|/)
            .map(cellText),
      );
}

/** A Markdown cell as plain text: no emphasis, code ticks or link targets. */
function cellText(cell: string): string {
   return cell
      .replace(/\\\|/g, "|")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/(\*\*|__)(.+?)\1/g, "$2")
      .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=$|[\s).,:;!?])/g, "$1$2")
      .replace(/~~(.+?)~~/g, "$1")
      .replace(/<br\s*\/?>/gi, " ")
      .trim();
}

export const rowsToCsv = (rows: string[][]) =>
   rows
      .map((r) => r.map((c) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(","))
      .join("\n");

/** Tabs and newlines would end a cell here: they become spaces. */
export const rowsToTsv = (rows: string[][]) =>
   rows.map((r) => r.map((c) => c.replace(/[\t\r\n]+/g, " ")).join("\t")).join("\n");

export function rowsToMarkdown(rows: string[][]): string {
   const line = (r: string[]) =>
      `| ${r.map((c) => c.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ")).join(" | ")} |`;
   const [head = [], ...body] = rows;
   return [line(head), line(head.map(() => "---")), ...body.map(line)].join("\n");
}

/** A download made of text. */
export const textFile = (s: string, type: string) => () => Promise.resolve(new Blob([s], { type }));

/** Downloads of a table: its Markdown (the source when there is one), CSV, TSV. */
export function tableFormats(name: string, rows: string[][], markdown?: string): ExportFormat[] {
   return [
      {
         label: "Markdown",
         file: `${name}.md`,
         blob: textFile(markdown ?? rowsToMarkdown(rows), "text/markdown"),
      },
      { label: "CSV", file: `${name}.csv`, blob: textFile(rowsToCsv(rows), "text/csv") },
      {
         label: "TSV",
         file: `${name}.tsv`,
         blob: textFile(rowsToTsv(rows), "text/tab-separated-values"),
      },
   ];
}

/** A diagram as a standalone SVG, in the app's theme. Throws Mermaid's message when it does not parse. */
export async function mermaidSvg(source: string) {
   const dark = document.documentElement.classList.contains("dark");
   const out = await drawMermaid(dark, source);
   if ("error" in out) throw new Error(out.error);
   const svg = standaloneSvg(out.svg, getComputedStyle(document.body).fontFamily);
   if (!svg) throw new Error("Mermaid gave a diagram without a size.");
   return svg;
}

export function mermaidFormats(name: string, source: string): ExportFormat[] {
   return [
      {
         label: "PNG",
         file: `${name}.png`,
         blob: async () => svgToPng(await mermaidSvg(source)),
      },
      {
         label: "SVG",
         file: `${name}.svg`,
         blob: async () => new Blob([(await mermaidSvg(source)).xml], { type: "image/svg+xml" }),
      },
      { label: "Mermaid source", file: `${name}.mmd`, blob: textFile(source, "text/plain") },
   ];
}

/** A title as a file name: the title itself, without what file systems refuse. */
export const fileName = (title: string) =>
   title
      // biome-ignore lint/suspicious/noControlCharactersInRegex: file systems refuse them
      .replace(/[/\\:*?"<>|\u0000-\u001f]+/g, " ")
      .replace(/\s+/g, " ")
      .slice(0, 100)
      .replace(/^[\s.]+|[\s.]+$/g, "") || "artifact";
