import type { Frontend, FrontendManifest } from "@harness/api";
import manifest from "../manifest.json";
import { CanvasRequest } from "./agent/Request";
import { View } from "./View";

// JSON imports widen `effect` to a string; gen-manifests writes only "write" there.
export const frontend: Frontend = {
   manifest: manifest as FrontendManifest,
   View,
   Request: CanvasRequest,
};
