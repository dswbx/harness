import type { AppDef, AppInfo, AppState, DefinedApp, SessionApi } from "@harness/api";
import { initialState, type ThreadState } from "@harness/frontend-kit/state";
import { TooltipProvider } from "@harness/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultLayout, isOpen, type Layout, reconcile } from "../../shell/dock/model";
import { type PanelPlace, usePanelHost } from "../../shell/usePanelHost";
import { AppPanel } from "./AppPanel";
import { appRef } from "./apps";
import { appPanels } from "./panel";

const mem = new Map<string, string>();
beforeEach(() => {
   mem.clear();
   vi.stubGlobal("localStorage", {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, String(v)),
      removeItem: (k: string) => void mem.delete(k),
   });
});
afterEach(() => {
   cleanup();
   vi.unstubAllGlobals();
});

const def = (id: string, over: Partial<AppDef> = {}): AppDef => ({
   id,
   name: id.toUpperCase(),
   command: "npm run dev",
   folder: { type: "session", path: id },
   port: null,
   env: {},
   ...over,
});
const info = (id: string, state: AppState, url: string | null = null): AppInfo => ({
   id,
   state,
   url,
   app_port: 5173,
   proxy_port: 41000,
});

/** A SessionApi with the Apps methods: `infos` is what `listApps` returns; `changed()` sends AppsChanged. */
function fakeApi(infos: AppInfo[]) {
   let onChange: (() => void) | null = null;
   const api = {
      sessionId: "s",
      listApps: vi.fn(async () => infos),
      appsChanged: vi.fn(async (f: () => void) => {
         onChange = f;
         return () => {};
      }),
      appLogRead: vi.fn(async () => ({
         lines: [{ seq: 0, source: "stderr", text: "Error: port in use" }],
         next: 1,
      })),
      appLogChanged: vi.fn(async () => () => {}),
      appStart: vi.fn(async () => {}),
      appStop: vi.fn(async () => {}),
      appRestart: vi.fn(async () => {}),
      appRemove: vi.fn(async () => {}),
   };
   return {
      api: api as unknown as SessionApi,
      raw: api,
      set: (l: AppInfo[]) => {
         infos = l;
      },
      changed: () => onChange?.(),
   };
}

const NO_PANELS: never[] = [];
const FAMILIES = [appPanels];

function setup(api: SessionApi, apps: readonly DefinedApp[]) {
   const out = {} as { host: ReturnType<typeof usePanelHost>; lay: Layout };
   let state: ThreadState = { ...initialState(), apps };
   function Harness({ tick }: { tick: number }) {
      const [lay, setLay] = useState(defaultLayout);
      const places = useRef<PanelPlace[]>([]);
      const update = useCallback(
         (f: (l: Layout) => Layout) => setLay((l) => f(reconcile(l, places.current))),
         [],
      );
      const host = usePanelHost({
         api,
         state,
         variant: "full",
         lay,
         update,
         chat: null,
         host: {},
         panels: NO_PANELS,
         families: FAMILIES,
      });
      places.current = host.places;
      const [placed, setPlaced] = useState<PanelPlace[]>([]);
      useEffect(() => setPlaced(host.places), [host.places]);
      const withPlaces = reconcile(lay, placed);
      useEffect(() => {
         if (withPlaces !== lay) setLay(withPlaces);
      }, [withPlaces, lay]);
      out.host = host;
      out.lay = withPlaces;
      return <span data-tick={tick} />;
   }
   const view = render(<Harness tick={0} />);
   const again = (n: number, next?: readonly DefinedApp[]) => {
      if (next) state = { ...state, apps: next };
      view.rerender(<Harness tick={n} />);
   };
   return { out, again };
}

describe("App panels family", () => {
   it("lists the folded Apps as `app:<id>` panels on the right, dots by state", async () => {
      const f = fakeApi([
         info("a", { type: "running" }, "http://localhost:41000/"),
         info("b", { type: "starting" }),
         info("c", { type: "exited", code: 1 }),
         info("d", { type: "stopped" }),
      ]);
      const apps = ["a", "b", "c", "d"].map((id) => ({ def: def(id), created: 1 }));
      const { out } = setup(f.api, apps);
      await act(async () => {});
      expect(out.host.entries.map((e) => [e.id, e.label, e.placement.edge])).toEqual([
         ["app:a", "A", "right"],
         ["app:b", "B", "right"],
         ["app:c", "C", "right"],
         ["app:d", "D", "right"],
      ]);
      expect(["a", "b", "c", "d"].map((id) => out.host.statuses.get(`app:${id}`)?.dot)).toEqual([
         "ok",
         "busy",
         "error",
         undefined,
      ]);
   });

   it("follows AppsChanged", async () => {
      const f = fakeApi([info("a", { type: "stopped" })]);
      const { out } = setup(f.api, [{ def: def("a"), created: 1 }]);
      await act(async () => {});
      expect(out.host.statuses.get("app:a")?.dot).toBeUndefined();
      f.set([info("a", { type: "starting" })]);
      await act(async () => f.changed());
      expect(out.host.statuses.get("app:a")?.dot).toBe("busy");
   });

   it("opens an App the Agent created after the View opened, once; replayed ones stay closed", async () => {
      const f = fakeApi([]);
      const { out, again } = setup(f.api, [{ def: def("old"), created: 1 }]);
      await act(async () => {});
      expect(isOpen(out.lay, "app:old")).toBe(false);
      const fresh = { def: def("new"), created: Date.now() + 10_000 };
      act(() => again(1, [{ def: def("old"), created: 1 }, fresh]));
      expect(isOpen(out.lay, "app:new")).toBe(true);
      act(() => out.host.ctx.hide(appRef("new")));
      act(() => again(2));
      // A later change that is not a new creation (`created` unchanged) keeps it closed.
      act(() =>
         again(3, [
            { def: def("old"), created: 1 },
            { ...fresh, def: def("new", { command: "bun dev" }) },
         ]),
      );
      expect(isOpen(out.lay, "app:new")).toBe(false);
   });

   it("a click on a link to a running App opens its panel; other links are untouched", async () => {
      const f = fakeApi([
         info("a", { type: "running" }, "http://localhost:41000/"),
         info("b", { type: "stopped" }),
      ]);
      const { out } = setup(f.api, [
         { def: def("a"), created: 1 },
         { def: def("b"), created: 1 },
      ]);
      await act(async () => {});
      const link = (href: string) => {
         const a = document.createElement("a");
         a.href = href;
         a.textContent = "x";
         document.body.append(a);
         return a;
      };
      const own = vi.fn();
      const app = link("http://127.0.0.1:41000/todos");
      app.addEventListener("click", own);
      let ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      act(() => void app.dispatchEvent(ev));
      expect(ev.defaultPrevented).toBe(true);
      expect(own).not.toHaveBeenCalled();
      expect(isOpen(out.lay, "app:a")).toBe(true);
      const other = link("http://localhost:3000/");
      ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      other.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
      app.remove();
      other.remove();
   });
});

describe("AppPanel body", () => {
   const show = (d: AppDef, i: AppInfo | undefined, api = fakeApi([]).api) =>
      render(
         <TooltipProvider>
            <AppPanel api={api} def={d} info={i} />
         </TooltipProvider>,
      );
   const body = () => document.querySelector("[data-app-body]")!.getAttribute("data-app-body");

   it("stopped: a Start button that starts it, and the command", async () => {
      const f = fakeApi([]);
      show(def("todo"), info("todo", { type: "stopped" }), f.api);
      expect(body()).toBe("stopped");
      expect(screen.getByText("TODO is not running")).toBeTruthy();
      expect(screen.getByText("npm run dev")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /Start TODO/ }));
      expect(f.raw.appStart).toHaveBeenCalledWith("todo");
   });

   it("a failed Start shows its error until the next action", async () => {
      const f = fakeApi([]);
      f.raw.appStart.mockRejectedValueOnce({ code: "conflict", message: "port 3000 is in use" });
      show(def("todo"), info("todo", { type: "stopped" }), f.api);
      await act(
         async () => void fireEvent.click(screen.getByRole("button", { name: /Start TODO/ })),
      );
      expect(screen.getByRole("alert").textContent).toBe("port 3000 is in use");
      await act(
         async () => void fireEvent.click(screen.getByRole("button", { name: /Start TODO/ })),
      );
      expect(screen.queryByRole("alert")).toBeNull();
   });

   it("starting: waits for the port with the logs open", async () => {
      show(def("todo"), info("todo", { type: "starting" }));
      await act(async () => {});
      expect(body()).toBe("starting");
      expect(screen.getByText("Waiting for localhost:5173…")).toBeTruthy();
      expect(screen.getByLabelText("App console")).toBeTruthy();
   });

   it("running: the page in a sandboxed frame", () => {
      show(def("todo"), info("todo", { type: "running" }, "http://localhost:41000/"));
      const frame = document.querySelector("iframe")!;
      expect(frame.getAttribute("src")).toBe("http://localhost:41000/");
      expect(frame.getAttribute("sandbox")).not.toContain("allow-top-navigation");
   });

   it("exited: the exit code, the last lines and Restart", async () => {
      const f = fakeApi([]);
      show(def("todo"), info("todo", { type: "exited", code: 1 }), f.api);
      await act(async () => {});
      expect(body()).toBe("ended");
      expect(screen.getByText("TODO stopped with exit code 1")).toBeTruthy();
      expect(screen.getByText("Error: port in use")).toBeTruthy();
      fireEvent.click(screen.getAllByRole("button", { name: /^Restart$/ }).at(-1)!);
      expect(f.raw.appRestart).toHaveBeenCalledWith("todo");
   });

   it("port-only and nothing listens: says so, with Retry", () => {
      show(
         def("docs", { command: null, port: 4321 }),
         info("docs", { type: "failed", reason: "nothing listens on 4321" }),
      );
      expect(body()).toBe("missing");
      expect(screen.getByText("Nothing listens on localhost:5173")).toBeTruthy();
      expect(screen.getByRole("button", { name: /Retry/ })).toBeTruthy();
   });

   it("footer: Console toggle, port, and controls by state", async () => {
      const f = fakeApi([]);
      const { unmount } = show(
         def("todo"),
         info("todo", { type: "running" }, "http://localhost:41000/"),
         f.api,
      );
      expect(screen.getByText("Port 5173")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Open in browser" })).toBeNull();
      for (const n of ["Restart", "Reload", "Stop"])
         expect(screen.getByRole("button", { name: n })).toBeTruthy();
      expect(screen.queryByLabelText("App console")).toBeNull();
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Console/ })));
      expect(screen.getByLabelText("App console")).toBeTruthy();
      expect(screen.getByRole("separator", { name: "Resize console" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      expect(f.raw.appStop).toHaveBeenCalledWith("todo");
      unmount();
      mem.clear();
      show(def("todo"), info("todo", { type: "stopped" }));
      expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
   });

   it("port-only: Reload only", () => {
      show(
         def("docs", { command: null, port: 4321 }),
         info("docs", { type: "running" }, "http://localhost:41000/"),
      );
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
   });
});
