import { appsOf } from "../../derive/apps";
import { CommandError } from "../../errors";
import type { AppDef, AppInfo, AppLogLine, AppLogSource } from "../../generated";
import type { MockTransport } from "../mock";
import type { Handlers } from "./types";

// The core's Apps (`apps/`, ADR 0033), pretended: nothing runs. A started App is "starting" for a
// second, then "running" at a made-up page served by the mock app (`app/public/mock/app-todo.html`).
// A command with "exit" in it ends with code 1; a port-only App finds nothing on its port.

/** One App's runtime state in the mock. */
export type MockApp = {
   info: AppInfo;
   lines: AppLogLine[];
   timer: ReturnType<typeof setTimeout> | null;
};

/** Where a running mock App shows: the page the browser mock serves. */
export const MOCK_APP_URL = "/mock/app-todo.html";

function defOf(mock: MockTransport, sid: string, id: string): AppDef {
   mock.session(sid);
   const app = appsOf(mock.logs.get(sid) ?? []).find((a) => a.def.id === id);
   if (!app) throw new CommandError("not_found", `unknown app ${id}`);
   return app.def;
}

function state(mock: MockTransport, sid: string, def: AppDef): MockApp {
   const key = `${sid}:${def.id}`;
   let a = mock.apps.get(key);
   if (!a) {
      const port = def.port ?? 5170 + mock.apps.size;
      a = {
         info: {
            id: def.id,
            state: { type: "stopped" },
            url: null,
            app_port: port,
            proxy_port: 41000 + mock.apps.size,
         },
         lines: [],
         timer: null,
      };
      mock.apps.set(key, a);
   }
   return a;
}

function log(mock: MockTransport, sid: string, a: MockApp, source: AppLogSource, text: string) {
   a.lines.push({ seq: a.lines.length, source, text });
   mock.emitApp({ type: "AppLogChanged", session_id: sid, app_id: a.info.id });
}

function set(mock: MockTransport, sid: string, a: MockApp, info: Partial<AppInfo>) {
   a.info = { ...a.info, ...info };
   mock.emitApp({ type: "AppsChanged", session_id: sid });
}

function stop(mock: MockTransport, sid: string, a: MockApp) {
   if (a.timer) clearTimeout(a.timer);
   a.timer = null;
   if (a.info.state.type === "stopped") return;
   log(mock, sid, a, "harness", "Stopped");
   set(mock, sid, a, { state: { type: "stopped" }, url: null });
}

/** Starts the App `id` of Session `sid` (also for the `/app` magic prompt). */
export function startMockApp(mock: MockTransport, sid: string, id: string) {
   const def = defOf(mock, sid, id);
   const a = state(mock, sid, def);
   stop(mock, sid, a);
   const port = a.info.app_port;
   if (!def.command) {
      log(mock, sid, a, "harness", `Nothing listens on localhost:${port}`);
      set(mock, sid, a, {
         state: { type: "failed", reason: `nothing listens on ${port}` },
         url: null,
      });
      return;
   }
   log(mock, sid, a, "harness", `$ ${def.command}`);
   set(mock, sid, a, { state: { type: "starting" }, url: null });
   log(mock, sid, a, "stdout", "> todo@0.1.0 dev");
   a.timer = setTimeout(() => {
      a.timer = null;
      if (def.command!.includes("exit")) {
         log(mock, sid, a, "stderr", "Error: Cannot find module './server.js'");
         set(mock, sid, a, { state: { type: "exited", code: 1 }, url: null });
         return;
      }
      log(mock, sid, a, "stdout", `  VITE ready in 312 ms`);
      log(mock, sid, a, "stdout", `  ➜  Local:   http://localhost:${port}/`);
      log(mock, sid, a, "console", "[warn] Todo list is empty");
      set(mock, sid, a, { state: { type: "running" }, url: MOCK_APP_URL });
   }, 1000);
}

export const appsHandlers = {
   ListApps: (mock, cmd) => {
      mock.session(cmd.session_id);
      const apps = appsOf(mock.logs.get(cmd.session_id) ?? []).map(
         (a) => state(mock, cmd.session_id, a.def).info,
      );
      return { type: "Apps", apps };
   },
   AppStart: (mock, cmd) => {
      startMockApp(mock, cmd.session_id, cmd.app_id);
      return { type: "Ok" };
   },
   AppStop: (mock, cmd) => {
      const def = defOf(mock, cmd.session_id, cmd.app_id);
      stop(mock, cmd.session_id, state(mock, cmd.session_id, def));
      return { type: "Ok" };
   },
   AppRestart: (mock, cmd) => {
      startMockApp(mock, cmd.session_id, cmd.app_id);
      return { type: "Ok" };
   },
   AppRemove: (mock, cmd) => {
      const def = defOf(mock, cmd.session_id, cmd.app_id);
      stop(mock, cmd.session_id, state(mock, cmd.session_id, def));
      mock.apps.delete(`${cmd.session_id}:${def.id}`);
      mock.emit(cmd.session_id, { type: "AppRemoved", id: def.id }, null);
      mock.emitApp({ type: "AppsChanged", session_id: cmd.session_id });
      return { type: "Ok" };
   },
   AppLogRead: (mock, cmd) => {
      const def = defOf(mock, cmd.session_id, cmd.app_id);
      const a = state(mock, cmd.session_id, def);
      return {
         type: "AppLog",
         lines: a.lines.filter((l) => l.seq >= cmd.from),
         next: a.lines.length,
      };
   },
} satisfies Partial<Handlers>;
