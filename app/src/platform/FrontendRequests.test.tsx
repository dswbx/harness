import type { Frontend, FrontendRequestProps } from "@harness/api";
import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const registry: Record<string, Frontend> = {};
vi.mock("./registry", () => ({ registry }));

const { CLAIM_DELAY_MS, FrontendRequests } = await import("./FrontendRequests");
const { markShown } = await import("./shownSessions");

/** How often the test Frontend's `Request` ran, by window. */
const runs: string[] = [];

function requestIn(window: string) {
   return function Request({ api, request, onDone }: FrontendRequestProps) {
      // biome-ignore lint/correctness/useExhaustiveDependencies: one component per request
      useEffect(() => {
         runs.push(window);
         void api.answerFrontendRequest(request.request_id, { text: window }).finally(onDone);
      }, []);
      return null;
   };
}

async function setup() {
   const transport = new MockTransport(
      [],
      [
         {
            id: "canvas",
            name: "Canvas",
            version: "0",
            frontend_tools: [{ name: "look", description: "", input_schema: {}, replies: true }],
         },
      ],
   );
   const sid = await new HarnessClient(transport).createSession({
      folder: "/tmp/x",
      agentId: "codex",
      frontendId: "canvas",
   });
   registry.canvas = {
      manifest: { id: "canvas", frontend_tools: [{ name: "look", replies: true }] },
      View: () => null,
      Request: requestIn("window"),
   } as unknown as Frontend;
   return { transport, sid };
}

afterEach(() => {
   cleanup();
   vi.useRealTimers();
   runs.length = 0;
   for (const k of Object.keys(registry)) delete registry[k];
});

describe("FrontendRequests", () => {
   it("runs each request in one window only, however many windows listen", async () => {
      const { transport, sid } = await setup();
      // Two windows (main and a pop-out), both on the same core.
      render(
         <>
            <FrontendRequests transport={transport} />
            <FrontendRequests transport={transport} />
         </>,
      );
      const stop = markShown(sid);
      const answer = window.__harnessMockFrontendRequest?.(sid, "look", {});
      await waitFor(() => expect(runs).toHaveLength(1));
      expect(await answer).toEqual({ text: "window" });
      stop();
      expect(runs).toEqual(["window"]);
   });

   it("a window that does not show the Session claims only after a delay", async () => {
      vi.useFakeTimers();
      const { transport, sid } = await setup();
      const claims: string[] = [];
      const execute = transport.execute.bind(transport);
      transport.execute = (cmd) => {
         if (cmd.type === "ClaimFrontendRequest") claims.push(cmd.request_id);
         return execute(cmd);
      };
      render(<FrontendRequests transport={transport} />);
      await act(async () => {
         await vi.advanceTimersByTimeAsync(0);
      });
      void window.__harnessMockFrontendRequest?.(sid, "look", {});
      await act(async () => {
         await vi.advanceTimersByTimeAsync(CLAIM_DELAY_MS - 1);
      });
      expect(claims).toEqual([]);
      await act(async () => {
         await vi.advanceTimersByTimeAsync(1);
      });
      expect(claims).toHaveLength(1);

      // Shown here: at once.
      const stop = markShown(sid);
      void window.__harnessMockFrontendRequest?.(sid, "look", {});
      await act(async () => {
         await vi.advanceTimersByTimeAsync(0);
      });
      expect(claims).toHaveLength(2);
      stop();
   });
});
