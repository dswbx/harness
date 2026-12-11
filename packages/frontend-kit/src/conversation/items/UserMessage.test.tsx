import type { Event, EventKind, SessionApi } from "@harness/api";
import { TooltipProvider } from "@harness/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createReducer, type Item } from "../../state/reducer";
import { UserMessage } from "./UserMessage";

afterEach(cleanup);

const { init, reduce } = createReducer({ decodeTool: () => null });

const timelineFile = {
   name: "voice-timeline.md",
   mime: "text/markdown",
   path: "/s/attachments/a-voice-timeline.md",
   kind: "file" as const,
};

/** The user item the reducer makes of one `TurnStarted` line. */
function userItem(kind: Extract<EventKind, { type: "TurnStarted" }>) {
   const e: Event = { v: 1, seq: 3, session_id: "s1", thread_id: "main", ts_ms: 1, kind };
   const item = reduce(init(), e).items[0] as Extract<Item, { type: "user" }>;
   render(
      <TooltipProvider>
         <UserMessage item={item} api={{} as SessionApi} />
      </TooltipProvider>,
   );
   return item;
}

describe("UserMessage voice card", () => {
   it("renders the timeline rows from the Session Log; the timeline file is hidden", () => {
      userItem({
         type: "TurnStarted",
         turn_id: "t1",
         text: "Make this bigger.",
         attachments: [timelineFile],
         voice: ["rec_1"],
         voice_timelines: [
            {
               recording_id: "rec_1",
               duration_ms: 10_000,
               words: 3,
               actions: 1,
               excluded: 1,
               items: [
                  { t_ms: 400, kind: "speech", text: "Make this bigger." },
                  {
                     t_ms: 6400,
                     kind: "action",
                     text: 'switched panel "Files" → "Side chats"',
                     action_kind: "panel.switch",
                     action: 1,
                  },
               ],
            },
         ],
      });
      expect(screen.queryByText("voice-timeline.md")).toBeNull();
      expect(screen.getByText("Voice 0:10 · 3 words · 1 action")).toBeTruthy();
      expect(screen.queryByRole("list", { name: "Voice timeline" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show timeline" }));
      const rows = screen.getAllByRole("listitem").map((r) => r.textContent);
      expect(rows).toEqual([
         "00:00.4“Make this bigger.”",
         '00:06.4switched panel "Files" → "Side chats"',
      ]);
      expect(screen.getByText("1 action left out by you")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Hide timeline" }));
      expect(screen.queryByRole("list", { name: "Voice timeline" })).toBeNull();
   });

   it("an older message without the rows shows the timeline file, no card", () => {
      const item = userItem({
         type: "TurnStarted",
         turn_id: "t1",
         text: "Make this bigger.",
         attachments: [timelineFile],
         voice: ["rec_1"],
      });
      expect(item.voice).toBeUndefined();
      expect(screen.getByText("voice-timeline.md")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Show timeline" })).toBeNull();
   });
});
