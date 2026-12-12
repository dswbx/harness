import { FONT } from "./look";
import { coveredRuns } from "./runs";
import type { CanvasElement, Run } from "./schema";

// The text of copied elements as HTML for other apps (ADR 0040): one <p> per text-bearing element,
// runs as <b> <i> <u> <s> and a size as a font-size span; "\n" is <br>.

const escapeHtml = (s: string) =>
   s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const TAGS = [
   ["bold", "b"],
   ["italic", "i"],
   ["underline", "u"],
   ["strike", "s"],
] as const;

function runHtml(r: Run): string {
   let html = r.text.split("\n").map(escapeHtml).join("<br>");
   for (const [mark, tag] of [...TAGS].reverse()) if (r[mark]) html = `<${tag}>${html}</${tag}>`;
   return r.size ? `<span style="font-size:${FONT[r.size]}px">${html}</span>` : html;
}

/** The HTML of the text of `elements` in their order; null when none has text. */
export function elementsHtml(elements: readonly CanvasElement[]): string | null {
   const ps = elements.map(coveredRuns).filter((r) => r.length);
   return ps.length ? ps.map((r) => `<p>${r.map(runHtml).join("")}</p>`).join("") : null;
}
