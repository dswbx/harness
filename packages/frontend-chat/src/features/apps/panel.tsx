import { type AppInfo, type DefinedApp, useApps } from "@harness/api";
import { Globe } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { definePanelFamily } from "../../panels/contract";
import { AppPanel } from "./AppPanel";
import { useAppLinks } from "./appLinks";
import { appDot, appRef, appToAutoOpen } from "./apps";

export type AppsModel = {
   /** The Session's Apps, in the order first defined. */
   apps: readonly DefinedApp[];
   /** Their state by id; empty while loading. */
   infos: ReadonlyMap<string, AppInfo>;
};

const NONE: ReadonlyMap<string, AppInfo> = new Map();

/**
 * One panel per App of the Session (`app:<id>`, ADR 0033), from the `AppDefined` Events. Its icon's dot
 * shows the App's state. An App the Agent creates while the Session is open shows at once, once. A
 * click on a link to a running App opens its panel (`useAppLinks`; the model runs once per View).
 */
export const appPanels = definePanelFamily<AppsModel>({
   prefix: "app",
   useModel: ({ api, state, open }) => {
      const list = useApps(api, state.apps.length > 0);
      const infos = useMemo(() => (list ? new Map(list.map((a) => [a.id, a])) : NONE), [list]);
      useAppLinks(
         infos,
         useCallback((id: string) => open(appRef(id)), [open]),
      );
      const [openedAt] = useState(() => Date.now());
      // Keyed by id and creation time: a later change of the same App does not open it again.
      const fresh = appToAutoOpen(state.apps, openedAt);
      const freshId = fresh?.def.id;
      const freshAt = fresh?.created;
      useEffect(() => {
         if (freshId && freshAt) open(appRef(freshId));
      }, [freshId, freshAt, open]);
      return useMemo(() => ({ apps: state.apps, infos }), [state.apps, infos]);
   },
   instances: (m) =>
      m.apps.map(({ def }) => ({
         key: def.id,
         label: def.name,
         icon: Globe,
         iconName: "globe",
         placement: { edge: "right" },
         status: { presence: "ready", dot: appDot(m.infos.get(def.id)) },
      })),
   iconOf: () => Globe,
   Body: ({ model, ctx, instance }) => {
      const app = model.apps.find((a) => a.def.id === instance);
      if (!app) return null;
      return <AppPanel api={ctx.api} def={app.def} info={model.infos.get(instance)} />;
   },
});
