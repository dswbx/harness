import { describe, expect, it, vi } from "vitest";
import { composerKey } from "../review/reviewComments";
import { getPendingMessages, type PendingMessage } from "./pendingMessages";
import { sendFirstMessage, startSideThreadWith } from "./startSideThread";

const item: PendingMessage = {
   id: "m1",
   prompt: "Plan the route",
   inputs: [],
   files: [],
   comments: [
      { id: "c1", path: "src/a.ts", line: 3, side: "new", code: "let a", text: "why?" },
      { id: "q1", kind: "quote", quote: "the hills", text: "" },
      { id: "c2", kind: "file", path: "README.md", line: 1, code: "# Trip", text: "shorter" },
   ],
   snap: {} as never,
   status: "sending",
   base: 0,
};

function fakeApi(fail = false) {
   return {
      sessionId: "s-1",
      startSideThread: vi.fn(async () => {
         if (fail) throw new Error("no agent");
         return { thread_id: "t-9", forked: false };
      }),
      prompt: vi.fn(async () => {}),
   };
}

describe("startSideThreadWith", () => {
   it("starts the Thread, shows the message in its composer and sends it with its line comments", async () => {
      const api = fakeApi();
      const { threadId, sent } = await startSideThreadWith(
         api,
         { source: "fork" },
         "Plan the route",
         [],
         item,
      );
      expect(threadId).toBe("t-9");
      expect(api.startSideThread).toHaveBeenCalledWith({ source: "fork" });
      expect(getPendingMessages(composerKey("s-1", "t-9")).map((p) => p.id)).toEqual(["m1"]);
      await sent;
      expect(api.prompt).toHaveBeenCalledWith("Plan the route", [], "t-9", ["c1", "c2"]);
   });

   it("sends the voice recordings the message carries", async () => {
      const api = fakeApi();
      const voice = [{ recordingId: "rec_1", durationMs: 4000, words: 3 }];
      const { sent } = await startSideThreadWith(api, undefined, "Hi", [], {
         ...item,
         id: "m2",
         comments: [],
         voice,
      });
      await sent;
      expect(api.prompt).toHaveBeenCalledWith("Hi", [], "t-9", [], ["rec_1"]);
   });

   it("without a pending message, only sends", async () => {
      const api = fakeApi();
      const { sent } = await startSideThreadWith(api, undefined, "Hi", []);
      await sent;
      expect(api.prompt).toHaveBeenCalledWith("Hi", [], "t-9");
   });

   it("throws when the Thread does not start, and sends nothing", async () => {
      const api = fakeApi(true);
      await expect(startSideThreadWith(api, { source: "fresh" }, "Hi", [], item)).rejects.toThrow(
         "no agent",
      );
      expect(api.prompt).not.toHaveBeenCalled();
   });
});

describe("sendFirstMessage", () => {
   it("shows the message in the started Thread's composer and sends it, with no ids when it has no line comments", async () => {
      const api = fakeApi();
      const quoteOnly = {
         ...item,
         id: "m2",
         comments: item.comments.filter((c) => c.kind === "quote"),
      };
      const sent = sendFirstMessage(api, "t-7", "Why?", [], quoteOnly);
      expect(getPendingMessages(composerKey("s-1", "t-7")).map((p) => p.id)).toEqual(["m2"]);
      await sent;
      expect(api.prompt).toHaveBeenCalledWith("Why?", [], "t-7");
      expect(api.startSideThread).not.toHaveBeenCalled();
   });
});
