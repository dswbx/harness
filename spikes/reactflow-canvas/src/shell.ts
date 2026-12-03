import type { Terminal } from "@xterm/xterm";

// A fake shell that runs in the browser. Enough to type into and to judge
// xterm inside a zoomed canvas.

const FILES = ["README.md", "package.json", "src/", "docs/", "spikes/", "Cargo.toml", "notes.txt"];
const PROMPT = "\x1b[38;5;114m~/harness\x1b[0m \x1b[38;5;245m$\x1b[0m ";

export function attachShell(term: Terminal) {
  let line = "";
  const history: string[] = [];
  let hIndex = 0;

  const prompt = () => term.write(`\r\n${PROMPT}`);

  const run = (cmd: string) => {
    const [name, ...args] = cmd.trim().split(/\s+/);
    switch (name) {
      case "":
        return;
      case "help":
        term.write("\r\ncommands: help, echo, ls, pwd, date, whoami, cat, clear, seq, colors");
        return;
      case "echo":
        term.write(`\r\n${args.join(" ")}`);
        return;
      case "ls":
        term.write(`\r\n${FILES.map((f) => (f.endsWith("/") ? `\x1b[34m${f}\x1b[0m` : f)).join("  ")}`);
        return;
      case "pwd":
        term.write("\r\n/Users/you/harness");
        return;
      case "date":
        term.write(`\r\n${new Date().toString()}`);
        return;
      case "whoami":
        term.write("\r\nyou");
        return;
      case "cat":
        term.write(args[0] === "notes.txt" ? "\r\nbuy milk\r\nthink about canvases" : `\r\ncat: ${args[0] ?? ""}: No such file`);
        return;
      case "seq":
        for (let i = 1; i <= Number(args[0] ?? 50); i++) term.write(`\r\n${i}`);
        return;
      case "colors":
        term.write(`\r\n${[31, 32, 33, 34, 35, 36, 37].map((c) => `\x1b[${c}m██\x1b[0m`).join(" ")}`);
        return;
      case "clear":
        term.clear();
        term.write("\x1b[2K\r");
        return;
      default:
        term.write(`\r\nzsh: command not found: ${name}`);
    }
  };

  term.write(`fake shell. type \x1b[1mhelp\x1b[0m\r\n${PROMPT}`);

  return term.onData((d) => {
    if (d === "\r") {
      const cmd = line;
      line = "";
      run(cmd);
      if (cmd.trim()) history.push(cmd);
      hIndex = history.length;
      if (cmd.trim() === "clear") term.write(PROMPT);
      else prompt();
      return;
    }
    if (d === "\x7f") {
      if (line.length) {
        line = line.slice(0, -1);
        term.write("\b \b");
      }
      return;
    }
    if (d === "\x03") {
      line = "";
      term.write("^C");
      prompt();
      return;
    }
    if (d === "\x1b[A" || d === "\x1b[B") {
      hIndex = Math.max(0, Math.min(history.length, hIndex + (d === "\x1b[A" ? -1 : 1)));
      const next = history[hIndex] ?? "";
      term.write(`\x1b[2K\r${PROMPT}${next}`);
      line = next;
      return;
    }
    if (d.startsWith("\x1b")) return;
    line += d;
    term.write(d);
  });
}
