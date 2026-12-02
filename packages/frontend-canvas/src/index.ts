import type { Frontend } from "@harness/api";
import manifest from "../manifest.json";
import { CanvasRequest } from "./agent/Request";
import { View } from "./View";

export const frontend: Frontend = { manifest, View, Request: CanvasRequest };
