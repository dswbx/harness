import { describe, expect, it } from "vitest";
import type { VoiceAction } from "../generated";
import { describeVoiceAction, formatVoiceTime } from "./voiceAction";

// The same cases as the Rust tests in `crates/harness-voice/src/timeline.rs` (`describe_action`,
// `fmt_time`): the two must say the same.

const login = { id: "r1", label: "Login", type: "rect" };
const act = (a: Partial<VoiceAction>): VoiceAction => ({ t_ms: 0, kind: "el.select", ...a });

describe("describeVoiceAction", () => {
   it("matches the Rust wording (timeline.rs tests)", () => {
      // markdown_groups_words_between_actions
      expect(describeVoiceAction(act({ target: login }))).toBe('selected rect "Login" (#r1)');
      // markdown_move_and_label_fixes
      expect(
         describeVoiceAction(
            act({
               kind: "el.move",
               target: { id: "r12", label: "Login", type: "rect" },
               detail: { fromX: 10, fromY: 20, toX: 250, toY: 20 },
            }),
         ),
      ).toBe("moved #r12 (+240, +0)");
      // markdown_uses_the_frontend_text_and_a_generic_fallback
      const pin = act({
         kind: "canvas.pin",
         target: { id: "n7", label: "API notes", type: "note" },
      });
      expect(describeVoiceAction(pin)).toBe('canvas.pin note "API notes" (#n7)');
      expect(describeVoiceAction({ ...pin, text: 'pinned the note "API notes"' })).toBe(
         'pinned the note "API notes"',
      );
   });

   it("shows people no element ids, the Agent keeps them (people_see_no_element_ids_but_the_agent_does)", () => {
      const target = { id: "rect_mxiq", label: "banana", type: "rect" };
      const cases: [Partial<VoiceAction>, string, string][] = [
         [{ kind: "el.select" }, 'selected rect "banana" (#rect_mxiq)', 'selected rect "banana"'],
         [
            { kind: "el.move", detail: { fromX: 0, toX: 40, fromY: 0, toY: -12 } },
            "moved #rect_mxiq (+40, -12)",
            'moved rect "banana" (+40, -12)',
         ],
         [
            { kind: "el.color", detail: { from: "white", to: "blue" } },
            "colored #rect_mxiq white -> blue",
            'colored rect "banana" white -> blue',
         ],
         [
            { kind: "el.edit", detail: { before: "banana", after: "apple" } },
            'edited #rect_mxiq label "banana" -> "apple"',
            'edited rect label "banana" -> "apple"',
         ],
         [{ kind: "el.delete" }, 'deleted rect "banana" (#rect_mxiq)', 'deleted rect "banana"'],
      ];
      for (const [a, agent, people] of cases) {
         expect(describeVoiceAction(act({ target, ...a }))).toBe(agent);
         expect(describeVoiceAction(act({ target, ...a }), { ids: false })).toBe(people);
      }
   });

   it("names a panel switch (describes_a_panel_switch)", () => {
      expect(
         describeVoiceAction(
            act({
               kind: "panel.switch",
               target: { id: "side-chats", label: "Side chats", type: "panel" },
               detail: { from: "Files", to: "Side chats" },
            }),
         ),
      ).toBe('switched panel "Files" → "Side chats"');
   });

   it("names the chat and canvas kinds", () => {
      const msg = { id: "m1", label: "How does it work", type: "agent message" };
      expect(describeVoiceAction(act({ kind: "message.select", target: msg }))).toBe(
         'selected message "How does it work"',
      );
      expect(
         describeVoiceAction(act({ kind: "message.select", target: msg, detail: { text: "it" } })),
      ).toBe('selected text "it" in message "How does it work"');
      expect(
         describeVoiceAction(act({ kind: "panel.open", target: { id: "files", label: "Files" } })),
      ).toBe('opened panel "Files"');
      expect(
         describeVoiceAction(
            act({
               kind: "el.move",
               target: login,
               detail: { fromX: 100, fromY: 50, toX: 60, toY: 62 },
            }),
         ),
      ).toBe("moved #r1 (-40, +12)");
      expect(
         describeVoiceAction(
            act({ kind: "el.edit", target: login, detail: { before: "Log in", after: "Sign in" } }),
         ),
      ).toBe('edited #r1 label "Log in" -> "Sign in"');
      expect(describeVoiceAction(act({ kind: "el.delete", target: login }))).toBe(
         'deleted rect "Login" (#r1)',
      );
      // A blank text is no text; a kind without a target is the kind.
      expect(describeVoiceAction(act({ kind: "x.y", text: "  " }))).toBe("x.y");
   });
});

describe("formatVoiceTime", () => {
   it("rounds down to tenths (fmt_time_rounds_down_to_tenths)", () => {
      expect(formatVoiceTime(0)).toBe("00:00.0");
      expect(formatVoiceTime(65_450)).toBe("01:05.4");
      expect(formatVoiceTime(-3)).toBe("00:00.0");
   });
});
