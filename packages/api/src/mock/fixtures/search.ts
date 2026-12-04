import type { WorkspaceInfo } from "../../generated";
import type { MockTransport } from "../mock";

// Made-up Sessions about ports for the search overlay preview (ADR 0037): typing `port` finds a
// title, messages, a panel and a live Terminal line.

const h = 3600e3;

function ws(folder: string, branch: string): WorkspaceInfo {
   return {
      repo_root: folder,
      source_folder: folder,
      worktree_branch: null,
      base_branch: null,
      branch,
      pr: null,
      pr_state: null,
      pr_checks: null,
   };
}

/** Adds the search Sessions (`mock-port-1`, `mock-port-2`), their logs, a panel and a Terminal line. */
export function seedSearch(mock: MockTransport): void {
   const at = (sid: string, hoursAgo: number) => {
      const e = mock.logs.get(sid)?.at(-1);
      if (e) e.ts_ms = Date.now() - hoursAgo * h;
   };

   mock.addSession(
      "mock-port-1",
      "Agent apps port mapping",
      "chat",
      false,
      "/Users/me/harness",
      ws("/Users/me/harness", "app-ports"),
   );
   const a = mock.sessions.at(-1)!;
   a.created_ms = Date.now() - 30 * h;
   a.updated_ms = Date.now() - 3 * h;
   const turn = (sid: string, n: number, text: string, reply: string[], hoursAgo: number) => {
      mock.emit(sid, {
         type: "TurnStarted",
         turn_id: `t${n}`,
         text,
         attachments: [],
         context: null,
      });
      at(sid, hoursAgo);
      for (const chunk of reply) {
         mock.emit(sid, { type: "AgentMessageChunk", text: chunk });
         at(sid, hoursAgo);
      }
      mock.emit(sid, { type: "TurnEnded", turn_id: `t${n}`, stop_reason: "end_turn" });
      at(sid, hoursAgo);
   };
   turn(
      "mock-port-1",
      1,
      "How should each App get its own port when several run at once?",
      [
         "Each App gets a free port from the range 41000–41999. ",
         "The proxy then binds to port 8787 and forwards to it, so the URL stays the same.",
      ],
      29,
   );
   turn(
      "mock-port-1",
      2,
      "Write the port table into a panel.",
      ["Done: `ports.md` lists every App with its port and proxy port."],
      3,
   );
   mock.panelFiles.set(
      "mock-port-1",
      new Map([
         [
            "ports.md",
            "# Port map\n\n| App | Port | Proxy port |\n|---|---|---|\n| todo-app | 41003 | 8787 |\n| docs | 41007 | 8788 |\n",
         ],
      ]),
   );
   mock.panelMtimes.set("mock-port-1/ports.md", Date.now() - 3 * h);

   mock.addSession(
      "mock-port-2",
      "Dev server will not start",
      "chat",
      false,
      "/Users/me/jsonv-ts",
      ws("/Users/me/jsonv-ts", "main"),
   );
   const b = mock.sessions.at(-1)!;
   b.created_ms = Date.now() - 8 * h;
   b.updated_ms = Date.now() - 1 * h;
   turn(
      "mock-port-2",
      1,
      "bun run dev fails right away. Why?",
      [
         "Another process already listens on port 5173. ",
         "Stop the old dev server, or start Vite with `--port 5174`.",
      ],
      1,
   );
   mock.terminalText.set(
      "mock-port-2:1",
      [
         "$ bun run dev",
         "$ vite --port 5173 --strictPort",
         "error when starting dev server:",
         "Error: listen EADDRINUSE: address already in use :::5173",
         "    at Server.setupListenHandle [as _listen2] (node:net:1817:16)",
         "$ ",
      ].join("\n"),
   );
   // An HTML panel, so the overlay's preview shows a rendered frame too.
   mock.panelFiles.set(
      "mock-port-2",
      new Map([
         [
            "dev-ports.html",
            "<h2>Dev ports</h2>\n<ul>\n  <li><b>5173</b>: taken by an old Vite process</li>\n  <li><b>5174</b>: free, use <code>--port 5174</code></li>\n</ul>\n",
         ],
      ]),
   );
   mock.panelMtimes.set("mock-port-2/dev-ports.html", Date.now() - 1 * h);
}
