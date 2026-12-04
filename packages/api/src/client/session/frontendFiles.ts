import type { Transport } from "../../transport/transport";
import { expectResult, run } from "../expect";
import type { SessionApi } from "../session";

type FrontendFiles = Pick<
   SessionApi,
   | "frontendRead"
   | "frontendReadImage"
   | "frontendWrite"
   | "frontendFileChanged"
   | "frontendList"
   | "frontendAddFiles"
   | "frontendAddSourceFiles"
   | "frontendCopyFiles"
   | "frontendOpenFile"
   | "frontendLinkPreview"
   | "panelSourceRead"
   | "panelSourceWrite"
   | "panelSourceChanged"
   | "openPanelSource"
   | "getState"
   | "patchState"
   | "reportFrontendError"
   | "editPanel"
   | "deletePanel"
   | "claimFrontendRequest"
   | "answerFrontendRequest"
>;

/** The Session's Frontend state (`frontend/`, panels), Session State and Frontend requests. */
export const frontendFilesApi = (transport: Transport, sessionId: string): FrontendFiles => ({
   frontendRead: async (path) => {
      const r = await expectResult(
         transport,
         { type: "FrontendRead", session_id: sessionId, path },
         "FrontendFile",
      );
      return { content: r.content, hash: r.hash, path: r.path };
   },
   panelSourceRead: async (name) => {
      const r = await expectResult(
         transport,
         { type: "PanelSourceRead", session_id: sessionId, name },
         "PanelSource",
      );
      return { content: r.content, hash: r.hash, mtime_ms: r.mtime_ms, path: r.path };
   },
   panelSourceWrite: async (name, content, baseHash = null) =>
      (
         await expectResult(
            transport,
            { type: "PanelSourceWrite", session_id: sessionId, name, content, base_hash: baseHash },
            "FileHash",
         )
      ).hash,
   panelSourceChanged: (onChange) =>
      transport.subscribeApp(
         (e) => e.type === "PanelSourceChanged" && e.session_id === sessionId && onChange(e.name),
      ),
   openPanelSource: (name) =>
      run(transport, { type: "OpenPanelSource", session_id: sessionId, name }),
   getState: async () =>
      (await expectResult(transport, { type: "GetState", session_id: sessionId }, "State")).state,
   patchState: (ops) => run(transport, { type: "PatchState", session_id: sessionId, ops }),
   reportFrontendError: (tool, item, message) =>
      run(transport, { type: "ReportFrontendError", session_id: sessionId, tool, item, message }),
   editPanel: (item_id, title, icon) =>
      run(transport, { type: "EditPanel", session_id: sessionId, item_id, title, icon }),
   deletePanel: (item_id) =>
      run(transport, { type: "DeletePanel", session_id: sessionId, item_id }),
   claimFrontendRequest: async (request_id) =>
      (
         await expectResult(
            transport,
            { type: "ClaimFrontendRequest", session_id: sessionId, request_id },
            "Claimed",
         )
      ).claimed,
   answerFrontendRequest: (request_id, answer) =>
      run(transport, {
         type: "AnswerFrontendRequest",
         session_id: sessionId,
         request_id,
         answer,
      }),
   frontendReadImage: async (path) => {
      const r = await expectResult(
         transport,
         { type: "FrontendReadImage", session_id: sessionId, path },
         "Attachment",
      );
      return { mime: r.mime, data: r.data };
   },
   frontendWrite: async (path, content, baseHash = null) =>
      (
         await expectResult(
            transport,
            { type: "FrontendWrite", session_id: sessionId, path, content, base_hash: baseHash },
            "FileHash",
         )
      ).hash,
   frontendFileChanged: (onChange) =>
      transport.subscribeApp(
         (e) => e.type === "FrontendFileChanged" && e.session_id === sessionId && onChange(e.path),
      ),
   frontendAddFiles: async (dir, files) =>
      (
         await expectResult(
            transport,
            { type: "FrontendAddFiles", session_id: sessionId, dir, files },
            "AddedFiles",
         )
      ).files,
   frontendAddSourceFiles: async (dir, sources) =>
      (
         await expectResult(
            transport,
            { type: "FrontendAddSourceFiles", session_id: sessionId, dir, sources },
            "AddedFiles",
         )
      ).files,
   frontendCopyFiles: async (dir, fromSessionId, paths) =>
      (
         await expectResult(
            transport,
            {
               type: "FrontendCopyFiles",
               session_id: sessionId,
               dir,
               from_session_id: fromSessionId,
               paths,
            },
            "AddedFiles",
         )
      ).files,
   frontendOpenFile: (path) =>
      run(transport, { type: "FrontendOpenFile", session_id: sessionId, path }),
   frontendLinkPreview: async (url, opts = {}) =>
      (
         await expectResult(
            transport,
            {
               type: "FrontendLinkPreview",
               session_id: sessionId,
               url,
               fresh: opts.fresh ?? false,
               image_dir: opts.imageDir ?? null,
            },
            "LinkPreview",
         )
      ).preview,
   frontendList: async (dir) =>
      (await expectResult(transport, { type: "FrontendList", session_id: sessionId, dir }, "Files"))
         .files,
});
