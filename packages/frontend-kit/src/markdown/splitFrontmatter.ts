/** One top-level key of a YAML frontmatter block. A list is `string[]`, `true`/`false` a boolean, all else text. */
export type FrontmatterField = { key: string; value: string | string[] | boolean };

const KEY = /^([A-Za-z_][\w.-]*):(?:[ \t]+(.*))?$/;
const FENCE = /^---[ \t]*$/;
const END = /^(?:---|\.\.\.)[ \t]*$/;

const unquote = (s: string) =>
   s.length >= 2 && (s[0] === '"' || s[0] === "'") && s.at(-1) === s[0] ? s.slice(1, -1) : s;

/** A one-line value: `[a, b]` is a list, `true`/`false` a boolean, quotes are dropped. */
function scalar(raw: string): FrontmatterField["value"] {
   const v = raw.trim();
   if (v === "true" || v === "false") return v === "true";
   if (v.startsWith("[") && v.endsWith("]"))
      return v
         .slice(1, -1)
         .split(",")
         .map((s) => unquote(s.trim()))
         .filter(Boolean);
   return unquote(v);
}

/** The value of a key from its own line (`head`) and the indented lines under it (`more`). */
function value(head: string, more: string[]): FrontmatterField["value"] {
   const lines = more.filter((l) => l.trim());
   const indent = Math.min(...lines.map((l) => l.length - l.trimStart().length));
   const dedented = lines.map((l) => l.slice(indent));
   if (head.startsWith("|")) return dedented.join("\n");
   if (head.startsWith(">")) return dedented.join(" ");
   if (!head && dedented.length && dedented.every((l) => /^- /.test(l)))
      return dedented.map((l) => unquote(l.slice(2).trim()));
   if (!head) return dedented.join("\n");
   if (!lines.length) return scalar(head);
   // A plain value that goes on over more lines: YAML folds them with spaces.
   return [head, ...lines.map((l) => l.trim())].join(" ");
}

/**
 * Splits a leading YAML frontmatter block (`---` lines around `key: value` lines) from Markdown. Only top-level keys
 * are read; nested ones stay text. `null` when the text has no such block, or when a line in it is not YAML this
 * reads (then a `---` rule at the start stays Markdown).
 */
export function splitFrontmatter(
   text: string,
): { fields: FrontmatterField[]; body: string } | null {
   if (!text.startsWith("---")) return null;
   const lines = text.split("\n");
   if (!FENCE.test(lines[0]!.replace(/\r$/, ""))) return null;
   const end = lines.findIndex((l, i) => i > 0 && END.test(l.replace(/\r$/, "")));
   if (end < 0) return null;
   const fields: FrontmatterField[] = [];
   let current: { key: string; head: string; more: string[] } | null = null;
   const flush = () => {
      if (current) fields.push({ key: current.key, value: value(current.head, current.more) });
   };
   for (const raw of lines.slice(1, end)) {
      const line = raw.replace(/\r$/, "");
      if (!line.trim() || line.startsWith("#")) {
         current?.more.push("");
         continue;
      }
      if (/^[ \t]/.test(line) || (current && line.startsWith("- ") && !current.head)) {
         if (!current) return null;
         current.more.push(line.startsWith("- ") ? `  ${line}` : line);
         continue;
      }
      const m = KEY.exec(line);
      if (!m) return null;
      flush();
      current = { key: m[1]!, head: (m[2] ?? "").trim(), more: [] };
   }
   flush();
   if (!fields.length) return null;
   return { fields, body: lines.slice(end + 1).join("\n") };
}
