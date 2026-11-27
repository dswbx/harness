// Imported first: forwards console output and errors to the Rust `report` command (stdout).
import { invoke } from "@tauri-apps/api/core";

const t0 = performance.now();

function fmt(arg: unknown): string {
   if (typeof arg === "string") return arg;
   if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
   try {
      return JSON.stringify(arg);
   } catch {
      return String(arg);
   }
}

// Drops `%c` markers and their style arguments.
function line(args: unknown[]): string {
   const out = [...args];
   if (typeof out[0] === "string" && out[0].includes("%c")) {
      const n = out[0].split("%c").length - 1;
      out[0] = out[0].replaceAll("%c", "");
      out.splice(1, n);
   }
   return out.map(fmt).join(" ");
}

export function report(text: string) {
   const ms = Math.round(performance.now() - t0);
   invoke("report", { line: `+${ms}ms ${text}` }).catch(() => {});
}

for (const level of ["log", "info", "warn", "error"] as const) {
   const orig = console[level].bind(console);
   console[level] = (...args: unknown[]) => {
      report(`console.${level}: ${line(args)}`);
      orig(...args);
   };
}

window.addEventListener("error", (e) => {
   report(`window.error: ${e.message} @ ${e.filename}:${e.lineno}`);
});
window.addEventListener("unhandledrejection", (e) => {
   report(`unhandledrejection: ${fmt(e.reason)}`);
});
document.addEventListener("securitypolicyviolation", (e) => {
   report(`csp: ${e.effectiveDirective} blocked ${e.blockedURI} (disposition ${e.disposition})`);
});

report(`location.href=${location.href}`);
report(`location.origin=${location.origin}`);
report(`location.protocol=${location.protocol}`);
report(`location.hostname=${location.hostname}`);
report(`import.meta.env.MODE=${import.meta.env.MODE} PROD=${import.meta.env.PROD}`);
