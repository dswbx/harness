/** `KEY=VALUE` lines of the custom Agent form's environment field: blank lines skipped, the key trimmed, the value kept as typed. Throws for a line without a key. */
export function parseEnvLines(text: string): Record<string, string> {
   const env: Record<string, string> = {};
   for (const line of text.split("\n")) {
      const l = line.trim();
      if (!l) continue;
      const i = l.indexOf("=");
      if (i < 1) throw new Error(`Invalid env line "${l}", expected KEY=VALUE`);
      env[l.slice(0, i).trim()] = l.slice(i + 1);
   }
   return env;
}
