import type { Frontend } from "@harness/api";
import { frontend as canvas } from "@harness/frontend-canvas";
import { frontend as chat } from "@harness/frontend-chat";
import { frontend as inspector } from "@harness/frontend-inspector";

/**
 * Static Frontend registry: Session.frontend_id -> Frontend module. Chat stays first: the host takes
 * the views no Session owns (shared artifacts, tasks, folder diff, gallery, Markdown editor) from the
 * first Frontend that has them.
 */
export const registry: Record<string, Frontend> = {
   [chat.manifest.id]: chat,
   [canvas.manifest.id]: canvas,
   [inspector.manifest.id]: inspector,
};
