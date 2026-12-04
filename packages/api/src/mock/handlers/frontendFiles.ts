import { applyStatePatch } from "../../derive/state";
import { CommandError } from "../../errors";
import { MOCK_PANEL_SOURCES } from "../fixtures/panels";
import { mockHash } from "../fixtures/shared";
import type { MockTransport } from "../mock";
import type { Handler, Handlers } from "./types";

/** The input of the live `render_ui` item `id` in a mock Session, like the core's projection. */
const liveItem = (mock: MockTransport, sessionId: string, id: string): Record<string, unknown> => {
   let live: Record<string, unknown> | null = null;
   for (const e of mock.logs.get(sessionId) ?? []) {
      const k = e.kind;
      if (k.type === "FrontendToolOutput" && k.tool === "render_ui") {
         const input = (k.input ?? {}) as Record<string, unknown>;
         if (input.id !== id) continue;
         live = input.remove === true ? null : input;
      } else if (k.type === "PanelDeleted" && k.tool === "render_ui" && k.id === id) {
         live = null;
      }
   }
   if (!live) throw new CommandError("not_found", `no render_ui item with id "${id}"`);
   return live;
};

/** Where a mock Session's `frontend/` is, as the core reports it. */
const frontendDir = (sessionId: string) =>
   `/Users/mock/.harness-dev/sessions/${sessionId}/frontend`;

/** Image types the canvas draws, with the extension the core gives them. */
const CANVAS_IMAGE: Record<string, string> = {
   "image/png": "png",
   "image/jpeg": "jpg",
   "image/gif": "gif",
   "image/webp": "webp",
};
const MB = 1024 * 1024;
/** A small made-up preview image (16x8 PNG) for `FrontendLinkPreview`. */
const MOCK_PREVIEW_PNG =
   "iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAIAAAB/FOjAAAAA8ElEQVR42g3Loc6GEQCA0f8SNdtXTLEpptgUU2yaqImaqInKM1f1v6efv59AC6zAC6IgC6qgCbpgCKZgCbbgCK7gCf5+Ei2xEi+JkiypkibpkiGZkiXZkiO5kie/oNAKq/CKqMiKqmiKrhiKqViKrTiKq3jqCwZtsAZviIZsqIZm6IZhmIZl2IZjuIZnvuDQDuvwjujIjupoju4YjulYju04jut47gsBHbABH4iBHKiBFuiBEZiBFdiBE7iBF76Q0Amb8ImYyImaaImeGImZWImdOImbeOkLBV2wBV+IhVyohVbohVGYhVXYhVO4hVf4B0fg4gFwXiR0AAAAAElFTkSuQmCC";

const mimeOf = (name: string): string => {
   const ext = name.split(".").pop()?.toLowerCase() ?? "";
   const byExt: Record<string, string> = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      webp: "image/webp",
      svg: "image/svg+xml",
      pdf: "application/pdf",
      md: "text/markdown",
      txt: "text/plain",
      json: "application/json",
      csv: "text/csv",
   };
   return byExt[ext] ?? "application/octet-stream";
};

/** The size of base64 data in bytes. */
const b64Size = (data: string) =>
   Math.max(
      0,
      Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0),
   );

/** An image's size from its bytes, where the browser can decode it (not in tests). */
async function imageSize(mime: string, data: string): Promise<[number, number] | null> {
   if (!data || typeof createImageBitmap === "undefined") return null;
   try {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
      const size: [number, number] = [bmp.width, bmp.height];
      bmp.close();
      return size;
   } catch {
      return null;
   }
}

/** A grey stand-in for an image dropped as a path: the mock has no file bytes. */
const PATH_IMAGE = btoa(
   '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#9ca3af"/></svg>',
);

const isShared = (input: Record<string, unknown>) =>
   typeof input.source === "string" && input.source.startsWith("shared:");

/** User title: trimmed, whitespace collapsed, at most 80 characters; empty is none. */
const cleanTitle = (t: string | null | undefined) =>
   t?.split(/\s+/).filter(Boolean).join(" ").slice(0, 80) || null;

/** As the core: a folder of plain names below `frontend/`, not one the core writes (`tools`, `files`). */
const inAddedArea = (rel: string) => {
   const parts = rel.split("/");
   return (
      !!rel &&
      parts.every((p) => p && p !== "." && p !== "..") &&
      !["tools", "files"].includes(parts[0]!)
   );
};

/** Like the core's `mark_used`: Frontend data (e.g. a canvas drawn on) uses a Quick Session. */
function markUsed(mock: MockTransport, sid: string) {
   const s = mock.session(sid);
   if (!s.unused) return;
   s.unused = false;
   mock.emitApp({
      type: "SessionStatus",
      session_id: sid,
      title: s.title,
      status: s.status,
      unused: false,
      unseen: s.unseen,
      title_explicit: s.title_explicit,
   });
}

const addFiles: Handler<"FrontendAddFiles"> = async (mock, cmd) => {
   mock.session(cmd.session_id);
   const dir = cmd.dir.replace(/^\/+|\/+$/g, "");
   if (!inAddedArea(dir))
      throw new CommandError("invalid", `"${dir}" is not a folder a Frontend can add files to`);
   if (cmd.files.length === 0) throw new CommandError("invalid", "no files");
   // Checked first, like the core: one refused file refuses all.
   const checked = cmd.files.map((f) => {
      const [name, given, data] =
         f.type === "data"
            ? [f.name, f.mime, f.data]
            : [f.path.split("/").pop() || "file", mimeOf(f.path), ""];
      const mime = !given || given === "application/octet-stream" ? mimeOf(name) : given;
      const size = f.type === "data" ? b64Size(data) : 1024;
      const [max, what] = CANVAS_IMAGE[mime] ? [20 * MB, "images"] : [100 * MB, "files"];
      if (size > max)
         throw new CommandError(
            "invalid",
            `${name} is too large: ${what} can be at most ${max / MB} MB`,
         );
      return { name, mime, data, size };
   });
   const files = [];
   for (const { name, mime, data, size } of checked) {
      let safe = (name.split(/[\\/]/).pop() ?? name)
         .replace(/[^A-Za-z0-9._-]/g, "_")
         .replace(/^\.+/, "");
      if (!safe) safe = "attachment";
      const ext = CANVAS_IMAGE[mime];
      if (ext && mimeOf(safe) !== mime) safe = `${safe}.${ext}`;
      const dot = safe.lastIndexOf(".");
      const [stem, suffix] = dot > 0 ? [safe.slice(0, dot), safe.slice(dot)] : [safe, ""];
      let stored = safe;
      for (let n = 2; mock.addedFiles.has(`${cmd.session_id}/${dir}/${stored}`); n++)
         stored = `${stem}-${n}${suffix}`;
      const path = `${dir}/${stored}`;
      mock.addedFiles.set(`${cmd.session_id}/${path}`, { mime, data });
      const dims = ext ? await imageSize(mime, data) : null;
      files.push({
         path,
         name,
         size,
         mime,
         natural_w: dims?.[0] ?? null,
         natural_h: dims?.[1] ?? null,
      });
   }
   markUsed(mock, cmd.session_id);
   return { type: "AddedFiles", files };
};

/** The mock has no disk: a source is checked as text (no `..`, absolute paths only below the Session's folder) and copied as a path input. */
const addSourceFiles: Handler<"FrontendAddSourceFiles"> = async (mock, cmd) => {
   const workspace = mock.session(cmd.session_id).folder.replace(/\/+$/, "");
   if (cmd.sources.length === 0) throw new CommandError("invalid", "no files");
   for (const s of cmd.sources) {
      const outside =
         s.split("/").includes("..") || (s.startsWith("/") && !s.startsWith(`${workspace}/`));
      if (outside)
         throw new CommandError(
            "policy_denied",
            `${s} is outside the allowed folders: the Workspace (${workspace}) or the Session Directory`,
         );
   }
   return addFiles(mock, {
      type: "FrontendAddFiles",
      session_id: cmd.session_id,
      dir: cmd.dir,
      files: cmd.sources.map((path) => ({ type: "path" as const, path })),
   });
};

/** Copies files another Session added (paths relative to its `frontend/`), like `addFiles` with their bytes. */
const copyFiles: Handler<"FrontendCopyFiles"> = async (mock, cmd) => {
   mock.session(cmd.session_id);
   mock.session(cmd.from_session_id);
   if (cmd.paths.length === 0) throw new CommandError("invalid", "no files");
   const files = cmd.paths.map((p) => {
      const rel = p.replace(/^\/+|\/+$/g, "");
      const f =
         rel.includes("/") && inAddedArea(rel)
            ? mock.addedFiles.get(`${cmd.from_session_id}/${rel}`)
            : undefined;
      if (!f) throw new CommandError("not_found", `${rel} is not a file the Frontend added`);
      return { type: "data" as const, name: rel.split("/").pop()!, mime: f.mime, data: f.data };
   });
   return addFiles(mock, {
      type: "FrontendAddFiles",
      session_id: cmd.session_id,
      dir: cmd.dir,
      files,
   });
};

export const frontendFilesHandlers = {
   EditPanel: (mock, cmd) => {
      mock.session(cmd.session_id);
      const input = liveItem(mock, cmd.session_id, cmd.item_id);
      if (isShared(input))
         throw new CommandError("invalid", `${cmd.item_id} is a shared artifact: rename it there`);
      mock.emit(cmd.session_id, {
         type: "PanelEdited",
         tool: "render_ui",
         id: cmd.item_id,
         title: cleanTitle(cmd.title),
         icon: cmd.icon?.trim().slice(0, 40) || null,
      });
      return { type: "Ok" };
   },
   DeletePanel: (mock, cmd) => {
      mock.session(cmd.session_id);
      const input = liveItem(mock, cmd.session_id, cmd.item_id);
      if (isShared(input))
         throw new CommandError(
            "invalid",
            `${cmd.item_id} is a shared artifact: detach it instead`,
         );
      if (typeof input.source === "string")
         mock.panelFiles.get(cmd.session_id)?.delete(input.source);
      mock.emit(cmd.session_id, { type: "PanelDeleted", tool: "render_ui", id: cmd.item_id });
      return { type: "Ok" };
   },
   ClaimFrontendRequest: (mock, cmd) => {
      // As the core: true for the first claim of a waiting request only.
      const waiting = mock.frontendRequests.get(cmd.request_id);
      const claimed = !!waiting && !waiting.claimed;
      if (waiting) waiting.claimed = true;
      return { type: "Claimed", claimed };
   },
   AnswerFrontendRequest: (mock, cmd) => {
      mock.frontendRequests.get(cmd.request_id)?.resolve(cmd.answer);
      mock.frontendRequests.delete(cmd.request_id);
      return { type: "Ok" };
   },
   PanelSourceRead: (mock, cmd) => {
      const content =
         mock.panelFiles.get(cmd.session_id)?.get(cmd.name) ?? MOCK_PANEL_SOURCES[cmd.name];
      if (content === undefined)
         throw new CommandError("not_found", `source "${cmd.name}" does not exist in panels_dir`);
      const mtime_ms =
         mock.panelMtimes.get(`${cmd.session_id}/${cmd.name}`) ?? Date.now() - 3 * 3_600_000;
      const path = `/Users/mock/.harness-dev/sessions/${cmd.session_id}/panels/${cmd.name}`;
      return { type: "PanelSource", content, hash: mockHash(content), mtime_ms, path };
   },
   PanelSourceWrite: (mock, cmd) => {
      mock.session(cmd.session_id);
      if (!/\.(md|html|json)$/.test(cmd.name) || cmd.name.split("/").some((p) => !p || p === ".."))
         throw new CommandError("policy_denied", `source "${cmd.name}" is outside panels_dir`);
      if (cmd.base_hash != null) {
         const cur =
            mock.panelFiles.get(cmd.session_id)?.get(cmd.name) ?? MOCK_PANEL_SOURCES[cmd.name];
         if (cmd.base_hash !== (cur === undefined ? "" : mockHash(cur)))
            throw new CommandError("conflict", `${cmd.name} changed elsewhere: reload it`);
      }
      // As the core's watcher: the change event follows the write.
      mock.writePanelFile(cmd.session_id, cmd.name, cmd.content);
      markUsed(mock, cmd.session_id);
      return { type: "FileHash", hash: mockHash(cmd.content) };
   },
   OpenPanelSource: (mock, cmd) => {
      if (!mock.editor) throw new CommandError("invalid", "choose an editor in Settings first");
      const path = `/Users/mock/.harness-dev/sessions/${cmd.session_id}/panels/${cmd.name}`;
      mock.opened.push({ path, line: null });
      console.info("[mock] open panel source in editor", mock.editor.type, path);
      return { type: "Ok" };
   },
   GetState: (mock, cmd) => {
      return { type: "State", state: mock.states.get(cmd.session_id) ?? {} };
   },
   PatchState: (mock, cmd) => {
      const next = applyStatePatch(mock.states.get(cmd.session_id) ?? {}, cmd.ops);
      mock.states.set(cmd.session_id, next);
      mock.emit(cmd.session_id, { type: "StateChanged", ops: cmd.ops, by: "user" });
      markUsed(mock, cmd.session_id);
      return { type: "Ok" };
   },
   FrontendReadImage: (mock, cmd) => {
      const file = mock.addedFiles.get(`${cmd.session_id}/${cmd.path}`);
      if (file)
         return file.data
            ? { type: "Attachment", mime: file.mime, data: file.data }
            : { type: "Attachment", mime: "image/svg+xml", data: PATH_IMAGE };
      const c = mock.frontendFiles.get(cmd.session_id)?.get(cmd.path);
      if (c === undefined) throw new CommandError("internal", `no such image: ${cmd.path}`);
      return { type: "Attachment", mime: "image/svg+xml", data: btoa(c) };
   },
   FrontendRead: (mock, cmd) => {
      mock.session(cmd.session_id);
      const content = mock.frontendFiles.get(cmd.session_id)?.get(cmd.path) ?? null;
      return {
         type: "FrontendFile",
         content,
         hash: content === null ? "" : mockHash(content),
         path: `${frontendDir(cmd.session_id)}/${cmd.path}`,
      };
   },
   FrontendWrite: (mock, cmd) => {
      mock.session(cmd.session_id);
      if (cmd.base_hash != null) {
         const cur = mock.frontendFiles.get(cmd.session_id)?.get(cmd.path);
         if (cmd.base_hash !== (cur === undefined ? "" : mockHash(cur)))
            throw new CommandError("conflict", `${cmd.path} changed elsewhere: reload it`);
      }
      mock.writeFrontendFile(cmd.session_id, cmd.path, cmd.content);
      markUsed(mock, cmd.session_id);
      return { type: "FileHash", hash: mockHash(cmd.content) };
   },
   FrontendAddFiles: addFiles,
   FrontendAddSourceFiles: addSourceFiles,
   FrontendCopyFiles: copyFiles,
   // Made-up pages: a URL with "fail" in it cannot be read, one with "plain" has no image.
   FrontendLinkPreview: async (mock, cmd) => {
      mock.session(cmd.session_id);
      let u: URL;
      try {
         u = new URL(cmd.url);
      } catch {
         throw new CommandError("invalid", `${cmd.url} is not a URL`);
      }
      if (cmd.url.includes("fail"))
         throw new CommandError("unavailable", `could not read ${cmd.url}: HTTP 404`);
      const host = u.hostname.replace(/^www\./, "");
      const words = u.pathname.split(/[/_-]+/).filter(Boolean);
      const title = words.length
         ? words.join(" ").replace(/^./, (c) => c.toUpperCase())
         : `${host} home`;
      const withImage = !cmd.url.includes("plain");
      let image_file = null;
      if (withImage && cmd.image_dir) {
         const r = await addFiles(mock, {
            type: "FrontendAddFiles",
            session_id: cmd.session_id,
            dir: cmd.image_dir,
            files: [
               { type: "data", name: "preview.png", mime: "image/png", data: MOCK_PREVIEW_PNG },
            ],
         });
         image_file = r.type === "AddedFiles" ? (r.files[0] ?? null) : null;
      }
      return {
         type: "LinkPreview",
         preview: {
            url: u.href,
            title,
            description: `A made-up page on ${host} for the browser mock. Its text is long enough to wrap onto a second line in a card.`,
            site_name: host,
            image: withImage ? `https://${u.host}/preview.png` : null,
            favicon: null,
            image_file,
         },
      };
   },
   FrontendOpenFile: (mock, cmd) => {
      const key = `${cmd.session_id}/${cmd.path}`;
      if (cmd.path.split("/").some((p) => p === ".."))
         throw new CommandError("policy_denied", `${cmd.path} is outside the Frontend's directory`);
      if (!cmd.path.includes("/") || !inAddedArea(cmd.path) || !mock.addedFiles.has(key))
         throw new CommandError("not_found", `${cmd.path} is not a file the Frontend added`);
      mock.openedFiles.push(key);
      return { type: "Ok" };
   },
   FrontendList: (mock, cmd) => {
      const dir = (cmd.dir ?? "").replace(/^\/|\/$/g, "");
      const files = [...(mock.frontendFiles.get(cmd.session_id)?.keys() ?? [])].filter(
         (p) => !dir || p.startsWith(`${dir}/`),
      );
      return { type: "Files", files };
   },
   ReportFrontendError: (mock, cmd) => {
      mock.session(cmd.session_id);
      // Like the core, a repeat of the same error is ignored.
      const repeat = mock.logs
         .get(cmd.session_id)!
         .some(
            (e) =>
               e.kind.type === "FrontendError" &&
               e.kind.tool === cmd.tool &&
               e.kind.item === cmd.item &&
               e.kind.message === cmd.message,
         );
      if (!repeat) {
         mock.emit(cmd.session_id, {
            type: "FrontendError",
            tool: cmd.tool,
            item: cmd.item,
            message: cmd.message,
         });
      }
      return { type: "Ok" };
   },
} satisfies Partial<Handlers>;
