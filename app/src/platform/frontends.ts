import type { Frontend, FrontendRequest, FrontendToggle } from "@harness/api";
import { registry } from "./registry";

const all = (): Frontend[] => Object.values(registry);

/** The Frontend that renders Shared Artifacts (they have no Session): the first one in the registry that can. */
export const sharedView = () => all().find((fe) => fe.SharedView)?.SharedView;

/** The Frontend that renders Folder Diff windows (a folder's diff, no Session): the first one in the registry that can. */
export const folderDiff = () => all().find((fe) => fe.FolderDiff)?.FolderDiff;

/** The Frontend that renders a Session's pop-out diff window (any Session's): the first one in the registry that can. */
export const sessionDiff = () => all().find((fe) => fe.SessionDiff)?.SessionDiff;

/** The Frontend that renders the All tasks view (ADR 0028): the first one in the registry that can. */
export const tasksView = () => all().find((fe) => fe.TasksView)?.TasksView;

/** The Frontend's component catalog page, if any Frontend has one. */
export const gallery = () => all().find((fe) => fe.Gallery)?.Gallery;

/** A Frontend's Markdown editor (the prompt box's), if any Frontend lends one. */
export const markdownEditor = () => all().find((fe) => fe.MarkdownEditor)?.MarkdownEditor;

/** The inert panel preview of a Session's own Frontend (the Command Overlay), if it has one. */
export const panelPreview = (frontendId: string | undefined) =>
   frontendId ? registry[frontendId]?.PanelPreview : undefined;

/** A Frontend's task detail (one task in full), if any Frontend lends one; the host gives it to every View. */
export const taskDetail = () => all().find((fe) => fe.TaskDetail)?.TaskDetail;

/** The preference switches the Frontends offer for an Appearance `group`. */
export const frontendToggles = (group: FrontendToggle["group"]): FrontendToggle[] =>
   all().flatMap((fe) => fe.toggles?.filter((t) => t.group === group) ?? []);

/**
 * The `Request` that answers a Frontend Tool call: the one of the Session's own Frontend, when it declares the
 * tool with `replies`. None otherwise (another Frontend never answers for it).
 */
export function requestView(request: Pick<FrontendRequest, "frontend_id" | "tool">) {
   const fe = registry[request.frontend_id];
   const declared = fe?.manifest.frontend_tools?.some((t) => t.name === request.tool && t.replies);
   return declared ? fe?.Request : undefined;
}
