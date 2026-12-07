import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { act, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { CanvasElement } from "./doc/schema";
import { useCanvas } from "./store";

const rect = (id: string): CanvasElement => ({
   id,
   type: "rect",
   x: 0,
   y: 0,
   w: 10,
   h: 10,
   style: {},
   createdAt: 1,
   createdBy: "user",
   label: id,
});

describe("useCanvas", () => {
   it("renders again when the file's state changes, not on each document change", async () => {
      const mock = new MockTransport([], []);
      const sid = await new HarnessClient(mock).createSession({
         folder: "/tmp/garden",
         agentId: "codex",
         frontendId: "canvas",
      });
      const api = createSessionApi(mock, sid);
      let renders = 0;
      let seen: ReturnType<typeof useCanvas> | null = null;
      function Probe() {
         renders++;
         seen = useCanvas(api);
         return null;
      }
      render(<Probe />);
      const store = seen!.store;
      await act(() => store.load());
      expect(seen!.status).toBe("ready");
      const before = renders;
      act(() => {
         store.apply([{ op: "create", element: rect("a") }]);
         for (let i = 0; i < 10; i++) store.apply([{ op: "move", ids: ["a"], dx: 1, dy: 0 }]);
      });
      expect(renders).toBe(before);
      store.dispose();
   });
});
