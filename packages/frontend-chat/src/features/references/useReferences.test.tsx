import type { LinearIssueEntry, LinearStatus, SessionApi } from "@harness/api";
import { FileRefProvider, useFileRefs } from "@harness/frontend-kit/files";
import { IssueRefProvider } from "@harness/frontend-kit/issueRefs";
import { PrRefProvider } from "@harness/frontend-kit/prRefs";
import type { Item } from "@harness/frontend-kit/state";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useReferences } from "./ReferencesPanel";

const items: Item[] = [
   {
      type: "user",
      id: "u1",
      text: "See `src/a.ts:12-20`.",
      ts: 0,
      attachments: [],
      context: null,
      from: null,
   },
];

function setup() {
   const readSessionFile = vi.fn(async (path: string, from: number) => ({
      path,
      start: from,
      lines: ["a", "b"],
      total: 40,
   }));
   const api = {
      readSessionFile,
      openInEditor: vi.fn(),
      approveSessionFile: vi.fn(async () => {}),
      revokeSessionFile: vi.fn(async () => {}),
      prContext: () => new Promise(() => {}),
      lookupPrs: vi.fn(),
      searchPrs: vi.fn(),
   } as unknown as SessionApi;
   const wrapper = ({ children }: { children: ReactNode }) => (
      <PrRefProvider api={api}>
         <FileRefProvider api={api}>{children}</FileRefProvider>
      </PrRefProvider>
   );
   return { readSessionFile, wrapper };
}

describe("useReferences", () => {
   it("looks nothing up, and has no count, before the panel was opened", () => {
      const { readSessionFile, wrapper } = setup();
      const { result } = renderHook(() => useReferences(items, false), { wrapper });
      expect(readSessionFile).not.toHaveBeenCalled();
      expect(result.current.count).toBeUndefined();
      expect(result.current.refs).toEqual([]);
   });

   it("looks each reference up once it was opened, then counts what exists", async () => {
      const { readSessionFile, wrapper } = setup();
      const { result, rerender } = renderHook(({ on }) => useReferences(items, on), {
         wrapper,
         initialProps: { on: false },
      });
      expect(readSessionFile).not.toHaveBeenCalled();
      rerender({ on: true });
      await waitFor(() => expect(result.current.count).toBe(1));
      expect(readSessionFile).toHaveBeenCalledTimes(1);
      expect(readSessionFile.mock.calls[0]![0]).toBe("src/a.ts");
      expect(result.current.refs).toHaveLength(1);
      // Opened once, the lookups are not repeated by later renders.
      rerender({ on: true });
      expect(readSessionFile).toHaveBeenCalledTimes(1);
   });

   it("reads the files again after access to a file changed", async () => {
      const { readSessionFile, wrapper } = setup();
      const { result, rerender } = renderHook(
         () => ({ refs: useReferences(items, true), reader: useFileRefs()! }),
         { wrapper },
      );
      await waitFor(() => expect(result.current.refs.count).toBe(1));
      expect(readSessionFile).toHaveBeenCalledTimes(1);
      // Allow and Remove access drop the reader's reads: the panel reads again and keeps its refs.
      for (const change of ["allow", "revoke"] as const) {
         const calls = readSessionFile.mock.calls.length;
         await act(() => result.current.reader[change]("~/.made-up/notes.txt"));
         rerender();
         await waitFor(() => expect(readSessionFile).toHaveBeenCalledTimes(calls + 1));
         await waitFor(() => expect(result.current.refs.checking).toBe(false));
         expect(result.current.refs.count).toBe(1);
         expect(result.current.refs.refs).toHaveLength(1);
      }
   });
});

describe("useReferences with Linear", () => {
   it("asks the issues again after LinearChanged cleared the store, instead of checking forever", async () => {
      const status: LinearStatus = {
         connected: true,
         source: "keychain",
         workspace: { name: "Acme", url_key: "acme" },
         user: null,
         teams: [],
         settings: { prefixes: ["ACM"], issue_context: true, agent_tools: true },
         error: null,
      };
      const changed = new Set<() => void>();
      const lookupIssues = vi.fn(
         async (keys: string[]): Promise<LinearIssueEntry[]> =>
            keys.map(() => ({ status: "missing" })),
      );
      const api = {
         prContext: () => new Promise(() => {}),
         lookupPrs: vi.fn(),
         searchPrs: vi.fn(),
         linearStatus: async () => status,
         lookupIssues,
         searchIssues: async () => [],
         onLinearChanged: async (cb: () => void) => {
            changed.add(cb);
            return () => void changed.delete(cb);
         },
      } as unknown as SessionApi;
      const wrapper = ({ children }: { children: ReactNode }) => (
         <PrRefProvider api={api}>
            <IssueRefProvider api={api}>{children}</IssueRefProvider>
         </PrRefProvider>
      );
      const said: Item[] = [{ ...items[0]!, text: "See ACM-7." } as Item];
      const { result } = renderHook(() => useReferences(said, true), { wrapper });
      await waitFor(() => expect(lookupIssues).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(result.current.checking).toBe(false));
      await waitFor(() => expect(changed.size).toBe(1));
      act(() => changed.forEach((f) => f()));
      await waitFor(() => expect(lookupIssues).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(result.current.checking).toBe(false));
   });
});
