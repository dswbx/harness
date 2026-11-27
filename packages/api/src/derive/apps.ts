import type { AppDef, Event } from "../generated";

/**
 * A Session's App (ADR 0033), folded from its `AppDefined` and `AppRemoved` Events. `created`: when the
 * newest `AppDefined` with `created` set was logged (0: none), so a View can open the panel of an App
 * the Agent made while it was open.
 */
export type DefinedApp = { def: AppDef; created: number };

/**
 * One step of the Apps projection. Apps keep the order they were first defined in; a later
 * `AppDefined` for the same id replaces its definition in place (newest wins), `AppRemoved` drops it.
 * Returns `list` itself when `e` changes nothing.
 */
export function stepApps(list: readonly DefinedApp[], e: Event): readonly DefinedApp[] {
   const k = e.kind;
   if (k.type === "AppDefined") {
      const i = list.findIndex((a) => a.def.id === k.app.id);
      const prev = i >= 0 ? list[i]! : null;
      const next: DefinedApp = { def: k.app, created: k.created ? e.ts_ms : (prev?.created ?? 0) };
      if (i < 0) return [...list, next];
      const out = list.slice();
      out[i] = next;
      return out;
   }
   if (k.type === "AppRemoved")
      return list.some((a) => a.def.id === k.id) ? list.filter((a) => a.def.id !== k.id) : list;
   return list;
}

/** Folds a whole log (or a batch) into the projection. */
export const appsOf = (events: readonly Event[]): readonly DefinedApp[] =>
   events.reduce(stepApps, [] as readonly DefinedApp[]);
