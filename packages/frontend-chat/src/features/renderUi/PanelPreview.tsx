import type { PanelPreviewProps, SessionApi } from "@harness/api";
import { FillFrame, NoOpenFrame } from "@harness/frontend-kit/htmlFrame";
import { useEffect, useMemo, useState } from "react";
import { RenderUi, type UiEnv } from "./RenderUi";
import { withSourceRoot } from "./sources";

const nothing = async () => {};

/**
 * What a preview renders against: it reads (the file, images, the Session State as it is now) and writes nothing.
 * Patches and messages go nowhere, so a press changes only this preview (RenderUi keeps its own copy) and is gone
 * when it closes. No `open` (file links are plain text), no `report` (errors stay here), no shared artifacts.
 */
function previewEnv(api: SessionApi, state: unknown): UiEnv {
   return {
      state,
      patch: nothing,
      send: nothing,
      files: {},
      readImage: (p) => api.frontendReadImage(p),
      readSource: (name) => api.panelSourceRead(name),
      scope: api.sessionId,
   };
}

/** A file-backed panel (ADR 0023) as its docked panel shows it, inert: the host's preview (`Frontend.PanelPreview`). */
export function PanelPreview({ api, path }: PanelPreviewProps) {
   // A `.json` tree reads the Session State: wait for it, so bound values do not flash empty.
   const [state, setState] = useState<{ value: unknown } | null>(null);
   useEffect(() => {
      let live = true;
      setState(null);
      api.getState().then(
         (value) => live && setState({ value }),
         () => live && setState({ value: null }),
      );
      return () => {
         live = false;
      };
   }, [api]);
   const env = useMemo(() => previewEnv(api, state?.value ?? null), [api, state]);
   const root = useMemo(() => withSourceRoot({ source: path }).root!, [path]);
   if (!state) return null;
   // An HTML panel fills a box of its own and scrolls itself, like the docked panel. Its frame opens no pages.
   if (path.endsWith(".html"))
      return (
         <div className="relative h-[min(440px,55vh)] overflow-hidden rounded-md border bg-background">
            <NoOpenFrame.Provider value>
               <FillFrame.Provider value>
                  <RenderUi root={root} env={env} />
               </FillFrame.Provider>
            </NoOpenFrame.Provider>
         </div>
      );
   return (
      <NoOpenFrame.Provider value>
         <RenderUi root={root} env={env} />
      </NoOpenFrame.Provider>
   );
}
