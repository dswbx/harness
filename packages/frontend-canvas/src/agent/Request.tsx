import type { FrontendRequestProps } from "@harness/api";
import { errText } from "@harness/api";
import { useCapture } from "@harness/frontend-kit/artifacts";
import { useEffect } from "react";
import { canvasStore } from "../store";
import { answerCanvas } from "./answer";

/** Requests this webview took on: StrictMode runs the effect twice, and `canvas_edit` must apply once. */
const taken = new Set<string>();

/**
 * Answers `canvas_get`, `canvas_edit` and `canvas_view` through the Session's `CanvasStore`, the one
 * the View uses, so it works with or without the board on screen. `canvas_view` renders off screen.
 */
export function CanvasRequest({ api, request, onDone }: FrontendRequestProps) {
   const { stage, shoot } = useCapture();
   // biome-ignore lint/correctness/useExhaustiveDependencies: one component per request
   useEffect(() => {
      if (taken.has(request.request_id)) return;
      taken.add(request.request_id);
      // Keeps the store listening while it answers, also with the board not on screen.
      const store = canvasStore(api);
      const release = store.retain();
      void answerCanvas(store, request, shoot)
         .catch((e) => ({ text: null, image: null, error: errText(e) }))
         .then((answer) => api.answerFrontendRequest(request.request_id, answer))
         .catch((e) => console.error(request.tool, e))
         .finally(() => {
            release();
            onDone();
         });
   }, []);
   return <>{stage}</>;
}
