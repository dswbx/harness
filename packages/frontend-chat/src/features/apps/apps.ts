import type { AppDef, AppInfo, DefinedApp } from "@harness/api";
import type { PanelDot, PanelRef } from "../../panels/contract";

/** The App panel of App `id` (ADR 0033). The `app` prefix is stored in layouts: never rename it. */
export const appRef = (id: string): PanelRef => ({ id: `app:${id}` });

/** The dot on an App panel's icon: green running, amber starting, red failed or ended, none stopped. */
export function appDot(info: AppInfo | undefined): PanelDot | undefined {
   switch (info?.state.type) {
      case "running":
         return "ok";
      case "starting":
         return "busy";
      case "failed":
      case "exited":
         return "error";
      default:
         return undefined;
   }
}

/** What an App panel's body shows. `missing`: nothing listens on a port-only App's port. */
export type AppBody = "loading" | "stopped" | "starting" | "running" | "ended" | "missing";

export function appBody(def: AppDef, info: AppInfo | undefined): AppBody {
   if (!info) return "loading";
   switch (info.state.type) {
      case "stopped":
         return "stopped";
      case "starting":
         return "starting";
      case "running":
         return info.url ? "running" : "starting";
      case "exited":
         return "ended";
      case "failed":
         return def.command ? "ended" : "missing";
   }
}

/** Why an App is not running, in a sentence: its exit code or the Harness's reason. */
export function endedText(name: string, info: AppInfo): string {
   const s = info.state;
   if (s.type === "exited")
      return s.code == null
         ? `${name} was stopped by a signal`
         : `${name} stopped with exit code ${s.code}`;
   if (s.type === "failed") return `${name} could not start: ${s.reason}`;
   return `${name} is not running`;
}

/** `localhost:<port>` of the App's own port (null: not known yet). */
export const hostOf = (info: AppInfo | undefined, def: AppDef): string | null => {
   const port = info?.app_port ?? def.port ?? null;
   return port == null ? null : `localhost:${port}`;
};

/**
 * The App's own port while it is Starting or Running (a port-only App: only while Running, when its
 * port answers). Null otherwise: a stopped App has no port to show.
 */
export const portOf = (info: AppInfo | undefined, def: AppDef): number | null => {
   const state = info?.state.type;
   const live = def.command ? state === "starting" || state === "running" : state === "running";
   return live ? (info?.app_port ?? def.port ?? null) : null;
};

/**
 * The App to open by itself: the newest one the Agent created (`AppDefined` with `created`) after the
 * View opened. Apps replayed with the Session never open.
 */
export function appToAutoOpen(apps: readonly DefinedApp[], openedAt: number): DefinedApp | null {
   const newest = apps.reduce<DefinedApp | null>(
      (a, x) => (!a || x.created > a.created ? x : a),
      null,
   );
   return newest && newest.created >= openedAt ? newest : null;
}

/** The console drawer: open, and its height in px (per Session and App). */
export type ConsoleState = { open: boolean; height: number };
export const DEFAULT_CONSOLE_HEIGHT = 176;

/** Old builds stored `"on"` / `"off"` (open flag only); now `{"v":1,"open":..,"height":..}`. */
export const parseConsole = (raw: string | null): ConsoleState => {
   if (raw === null || raw === "on" || raw === "off")
      return { open: raw === "on", height: DEFAULT_CONSOLE_HEIGHT };
   try {
      const v: unknown = JSON.parse(raw);
      if (v && typeof v === "object" && (v as { v?: unknown }).v === 1) {
         const { open, height } = v as { open?: unknown; height?: unknown };
         return {
            open: open === true,
            height:
               typeof height === "number" && Number.isFinite(height) && height > 0
                  ? height
                  : DEFAULT_CONSOLE_HEIGHT,
         };
      }
   } catch {}
   return { open: false, height: DEFAULT_CONSOLE_HEIGHT };
};
