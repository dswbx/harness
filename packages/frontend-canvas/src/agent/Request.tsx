import type { FrontendRequestProps } from "@harness/api";
import { errText } from "@harness/api";
import { useCapture } from "@harness/frontend-kit";
import { useEffect } from "react";
import { canvasStore } from "../store";
import { answerCanvas } from "./answer";

/**
 * Answers `canvas_get`, `canvas_edit` and `canvas_view` through the Session's `CanvasStore`, the one
 * the View uses, so it works with or without the board on screen. `canvas_view` renders off screen.
 */
export function CanvasRequest({ api, request, onDone }: FrontendRequestProps) {
   const { stage, shoot } = useCapture();
   // biome-ignore lint/correctness/useExhaustiveDependencies: one component per request
   useEffect(() => {
      void answerCanvas(canvasStore(api), request, shoot)
         .catch((e) => ({ text: null, image: null, error: errText(e) }))
         .then((answer) => api.answerFrontendRequest(request.request_id, answer))
         .catch((e) => console.error(request.tool, e))
         .finally(onDone);
   }, []);
   return <>{stage}</>;
}
