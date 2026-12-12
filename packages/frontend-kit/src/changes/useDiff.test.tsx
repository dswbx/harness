import type { Diff, DiffScope, SessionApi, WorkspaceInfo } from "@harness/api";
import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useDiff } from "./useDiff";

const patch = (path: string) =>
   `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`;

let n = 0;
/** A made-up Session whose diffs resolve when `answer` is called (per range `from..to`). */
function fakeApi() {
   const pending = new Map<string, { ok: (d: Diff) => void; fail: (e: Error) => void }>();
   const api = {
      sessionId: `use-diff-${n++}`,
      workspace: vi.fn(async () => ({ repo_root: "/repo" }) as WorkspaceInfo),
      gitStatus: vi.fn(async () => ({
         branch: "main",
         upstream: null,
         ahead: 0,
         behind: 0,
         files: [],
      })),
      gitDiff: vi.fn(
         (from: string | null, to: string | null) =>
            new Promise<Diff>((ok, fail) => pending.set(`${from}..${to}`, { ok, fail })),
      ),
   };
   const answer = (range: string, path: string) =>
      pending.get(range)?.ok({ from: "", to: "", files: [], patch: patch(path) });
   const fail = (range: string) => pending.get(range)?.fail(new Error("unknown revision"));
   return { api: api as unknown as SessionApi, raw: api, answer, fail };
}

const WIP: DiffScope = { from: "HEAD", to: null, label: "Uncommitted changes" };
const commit = (sha: string): DiffScope => ({ from: `${sha}^`, to: sha, label: sha });

describe("useDiff", () => {
   it("drops the shown diff when the range changes: no old files under a new scope, nor under its error", async () => {
      const { api, answer, fail } = fakeApi();
      const { result, rerender } = renderHook(({ scope }) => useDiff(api, scope, ""), {
         initialProps: { scope: WIP },
      });
      await waitFor(() => expect(api.gitDiff).toHaveBeenCalledWith("HEAD", null));
      answer("HEAD..null", "a.ts");
      await waitFor(() => expect(result.current.files.map((f) => f.path)).toEqual(["a.ts"]));
      rerender({ scope: commit("abc1234") });
      await waitFor(() => expect(result.current.diff).toBeNull());
      expect(result.current.files).toEqual([]);
      fail("abc1234^..abc1234");
      await waitFor(() => expect(result.current.error).toContain("unknown revision"));
      expect(result.current.files).toEqual([]);
   });

   it("not live: no git status polling", async () => {
      const { api, raw, answer } = fakeApi();
      const { result } = renderHook(() => useDiff(api, commit("abc1234"), "", { live: false }));
      await waitFor(() => expect(api.gitDiff).toHaveBeenCalledTimes(1));
      answer("abc1234^..abc1234", "b.ts");
      await waitFor(() => expect(result.current.files).toHaveLength(1));
      expect(raw.gitStatus).not.toHaveBeenCalled();
   });
});
