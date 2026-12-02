import type { AppDef, AppInfo, AppState, DefinedApp } from "@harness/api";
import { describe, expect, it } from "vitest";
import { appOfHref } from "./appLinks";
import { appBody, appDot, appToAutoOpen, endedText, hostOf, parseConsole, portOf } from "./apps";

const def = (over: Partial<AppDef> = {}): AppDef => ({
   id: "todo",
   name: "Todo",
   command: "npm run dev",
   folder: { type: "session", path: "todo" },
   port: null,
   env: {},
   ...over,
});
const info = (state: AppState, url: string | null = null): AppInfo => ({
   id: "todo",
   state,
   url,
   app_port: 5173,
   proxy_port: 41000,
});

describe("appDot", () => {
   it("green running, amber starting, red failed or ended, none stopped or unknown", () => {
      expect(appDot(info({ type: "running" }))).toBe("ok");
      expect(appDot(info({ type: "starting" }))).toBe("busy");
      expect(appDot(info({ type: "failed", reason: "x" }))).toBe("error");
      expect(appDot(info({ type: "exited", code: 1 }))).toBe("error");
      expect(appDot(info({ type: "stopped" }))).toBeUndefined();
      expect(appDot(undefined)).toBeUndefined();
   });
});

describe("appBody", () => {
   it("follows the state; a port-only App that failed shows that nothing listens", () => {
      expect(appBody(def(), undefined)).toBe("loading");
      expect(appBody(def(), info({ type: "stopped" }))).toBe("stopped");
      expect(appBody(def(), info({ type: "starting" }))).toBe("starting");
      expect(appBody(def(), info({ type: "running" }, "http://localhost:41000/"))).toBe("running");
      // Running but no URL yet: still waiting.
      expect(appBody(def(), info({ type: "running" }))).toBe("starting");
      expect(appBody(def(), info({ type: "exited", code: 1 }))).toBe("ended");
      expect(appBody(def(), info({ type: "failed", reason: "x" }))).toBe("ended");
      expect(appBody(def({ command: null }), info({ type: "failed", reason: "x" }))).toBe(
         "missing",
      );
   });
});

describe("texts", () => {
   it("names the exit code, a signal or the reason", () => {
      expect(endedText("Todo", info({ type: "exited", code: 2 }))).toBe(
         "Todo stopped with exit code 2",
      );
      expect(endedText("Todo", info({ type: "exited", code: null }))).toBe(
         "Todo was stopped by a signal",
      );
      expect(endedText("Todo", info({ type: "failed", reason: "nothing listens on 5173" }))).toBe(
         "Todo could not start: nothing listens on 5173",
      );
   });
   it("host and path", () => {
      expect(hostOf(info({ type: "stopped" }), def())).toBe("localhost:5173");
      expect(hostOf(undefined, def({ port: 4321 }))).toBe("localhost:4321");
      expect(hostOf(undefined, def())).toBeNull();
   });
   it("port label only while Starting or Running", () => {
      expect(portOf(info({ type: "running" }), def())).toBe(5173);
      expect(portOf(info({ type: "starting" }), def())).toBe(5173);
      for (const type of ["stopped", "exited", "failed"] as const) {
         const state =
            type === "exited"
               ? { type, code: 1 }
               : type === "failed"
                 ? { type, reason: "x" }
                 : { type };
         expect(portOf(info(state), def())).toBeNull();
      }
      expect(portOf(undefined, def({ port: 4321 }))).toBeNull();
      expect(portOf(info({ type: "starting" }), def({ command: null, port: 4321 }))).toBeNull();
      expect(portOf(info({ type: "running" }), def({ command: null, port: 4321 }))).toBe(5173);
   });
   it("console state: old on/off still loads, new format has a height", () => {
      expect(parseConsole(null)).toEqual({ open: false, height: 176 });
      expect(parseConsole("on")).toEqual({ open: true, height: 176 });
      expect(parseConsole("off")).toEqual({ open: false, height: 176 });
      expect(parseConsole('{"v":1,"open":true,"height":240}')).toEqual({ open: true, height: 240 });
      expect(parseConsole('{"v":1,"open":true,"height":-1}')).toEqual({ open: true, height: 176 });
      expect(parseConsole('{"v":2,"open":true}')).toEqual({ open: false, height: 176 });
      expect(parseConsole("junk")).toEqual({ open: false, height: 176 });
   });
});

describe("appToAutoOpen", () => {
   const app = (id: string, created: number): DefinedApp => ({ def: def({ id }), created });
   it("the newest App created after the View opened; none replayed", () => {
      expect(appToAutoOpen([app("a", 5), app("b", 20), app("c", 0)], 10)?.def.id).toBe("b");
      expect(appToAutoOpen([app("a", 5)], 10)).toBeNull();
      expect(appToAutoOpen([], 10)).toBeNull();
   });
});

describe("appOfHref", () => {
   const run = { ...info({ type: "running" }, "http://localhost:41000/"), id: "todo" };
   const off = { ...info({ type: "stopped" }, "http://localhost:42000/"), id: "off" };
   it("matches a running App's proxy port on localhost or 127.0.0.1, over http only", () => {
      expect(appOfHref("http://localhost:41000/x?y=1", [run, off])).toBe("todo");
      expect(appOfHref("http://127.0.0.1:41000/", [run])).toBe("todo");
      expect(appOfHref("https://localhost:41000/", [run])).toBeNull();
      expect(appOfHref("http://localhost:3000/", [run])).toBeNull();
      expect(appOfHref("http://example.com:41000/", [run])).toBeNull();
      expect(appOfHref("http://localhost:42000/", [off])).toBeNull();
      expect(appOfHref("not a url", [run])).toBeNull();
   });
});
