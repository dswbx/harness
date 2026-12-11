// The issues a message refers to, as a Markdown attachment for the Agent (like the Quick overlay's Window Context).
import type { AttachmentInput, LinearIssue } from "../generated";
import { base64 } from "../platform/base64";

/** The whole file is at most this many bytes. */
export const ISSUE_CONTEXT_MAX = 4096;
const NOTE = "\n\n_(cut: over 4 KB)_\n";
const FENCE = "\n```";
/** The most characters of one issue's description: a short one, so one long issue does not crowd out the others. */
export const ISSUE_CONTEXT_DESCRIPTION_MAX = 600;
const enc = new TextEncoder();

function section(i: LinearIssue): string {
   const lines = [
      `## ${i.identifier}: ${i.title}`,
      "",
      `- State: ${i.state.name}`,
      `- URL: ${i.url}`,
   ];
   if (i.assignee) lines.push(`- Assignee: ${i.assignee}`);
   if (i.priority_label) lines.push(`- Priority: ${i.priority_label}`);
   const d = i.description?.trim();
   if (d) lines.push("", shorten(d, ISSUE_CONTEXT_DESCRIPTION_MAX));
   return lines.join("\n");
}

/** At most `max` characters; a cut one ends in `…`. */
function shorten(text: string, max: number): string {
   const chars = [...text];
   if (chars.length <= max) return text;
   return closeFence(
      `${chars
         .slice(0, max - 1)
         .join("")
         .trimEnd()}…`,
   );
}

/** Closes a ``` fence a cut left open, so later text is not inside a code block. */
function closeFence(text: string): string {
   const open = text.split("\n").filter((l) => l.trimStart().startsWith("```")).length % 2 === 1;
   return open ? `${text}${FENCE}` : text;
}

/** Cuts a string to `max` bytes without splitting a character. */
function cutBytes(text: string, max: number): string {
   let out = "";
   let n = 0;
   for (const ch of text) {
      n += enc.encode(ch).length;
      if (n > max) break;
      out += ch;
   }
   return out;
}

/** One section per issue, at most 4 KB in all; what does not fit is cut at a character and noted. */
export function issueContextMarkdown(issues: readonly LinearIssue[]): string {
   const full = `# Linear issues\n\n${issues.map(section).join("\n\n")}\n`;
   if (enc.encode(full).length <= ISSUE_CONTEXT_MAX) return full;
   const room = ISSUE_CONTEXT_MAX - enc.encode(NOTE).length - enc.encode(FENCE).length;
   return `${closeFence(`${cutBytes(full, room - 3).trimEnd()}…`)}${NOTE}`;
}

/** The context as a pasted Markdown file: the core stores it and gives it to the Agent. */
export function issueContextAttachment(issues: readonly LinearIssue[]): AttachmentInput {
   return {
      type: "data",
      name: "linear-issues.md",
      mime: "text/markdown",
      data: base64(issueContextMarkdown(issues)),
   };
}
