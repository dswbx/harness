import type { Transport } from "../../transport/transport";
import { expectResult, run } from "../expect";
import type { SessionApi } from "../session";

type Apps = Pick<
   SessionApi,
   | "listApps"
   | "appStart"
   | "appStop"
   | "appRestart"
   | "appRemove"
   | "appLogRead"
   | "appsChanged"
   | "appLogChanged"
>;

export const appsApi = (transport: Transport, sessionId: string): Apps => ({
   listApps: async () =>
      (await expectResult(transport, { type: "ListApps", session_id: sessionId }, "Apps")).apps,
   appStart: (app_id) => run(transport, { type: "AppStart", session_id: sessionId, app_id }),
   appStop: (app_id) => run(transport, { type: "AppStop", session_id: sessionId, app_id }),
   appRestart: (app_id) => run(transport, { type: "AppRestart", session_id: sessionId, app_id }),
   appRemove: (app_id) => run(transport, { type: "AppRemove", session_id: sessionId, app_id }),
   appLogRead: async (app_id, from) => {
      const r = await expectResult(
         transport,
         { type: "AppLogRead", session_id: sessionId, app_id, from },
         "AppLog",
      );
      return { lines: r.lines, next: r.next };
   },
   appsChanged: (onChange) =>
      transport.subscribeApp(
         (e) => e.type === "AppsChanged" && e.session_id === sessionId && onChange(),
      ),
   appLogChanged: (onChange) =>
      transport.subscribeApp(
         (e) => e.type === "AppLogChanged" && e.session_id === sessionId && onChange(e.app_id),
      ),
});
