/** An env var name the shell accepts. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Names that usually hold a secret: pasted ones go to the Keychain. */
export const looksSecret = (name: string) =>
   /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i.test(name);

export type DotenvResult = {
   vars: { name: string; value: string }[];
   /** Lines that are not `NAME=value`, with their 1-based line number. */
   bad: { line: number; text: string }[];
};

/**
 * Parses `.env` text: `NAME=value` lines, an optional `export ` before the name, values in single
 * quotes (literal) or double quotes (`\n`, `\"` and `\\` escapes), `#` comments (a whole line, or
 * after an unquoted value following a space) and empty lines. A later line with the same name wins.
 */
export function parseDotenv(text: string): DotenvResult {
   const vars = new Map<string, string>();
   const bad: DotenvResult["bad"] = [];
   text.split(/\r?\n/).forEach((raw, i) => {
      const line = raw.trim();
      if (!line || line.startsWith("#")) return;
      const m = /^(?:export\s+)?([^=\s]+)\s*=\s*(.*)$/.exec(line);
      const value = m && ENV_NAME.test(m[1] ?? "") ? unquote(m[2] ?? "") : null;
      if (!m || value === null) {
         bad.push({ line: i + 1, text: raw });
         return;
      }
      vars.delete(m[1] as string);
      vars.set(m[1] as string, value);
   });
   return { vars: [...vars].map(([name, value]) => ({ name, value })), bad };
}

/** The value of `rest` (what follows `=`), or `null` when a quote is not closed. */
function unquote(rest: string): string | null {
   const q = rest[0];
   if (q === "'" || q === '"') {
      const end = closing(rest, q);
      if (end < 0) return null;
      const after = rest.slice(end + 1).trim();
      if (after && !after.startsWith("#")) return null;
      const inner = rest.slice(1, end);
      return q === "'"
         ? inner
         : inner.replace(/\\([n"\\])/g, (_, c: string) => (c === "n" ? "\n" : c));
   }
   const hash = rest.search(/\s#/);
   return (hash < 0 ? rest : rest.slice(0, hash)).trim();
}

function closing(s: string, q: string): number {
   for (let i = 1; i < s.length; i++) {
      if (q === '"' && s[i] === "\\") i++;
      else if (s[i] === q) return i;
   }
   return -1;
}
