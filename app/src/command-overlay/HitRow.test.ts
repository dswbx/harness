import { LayoutDashboard, MessageSquare, Puzzle } from "lucide-react";
import { describe, expect, it } from "vitest";
import { sessionIcon } from "./HitRow";

describe("sessionIcon", () => {
   it("uses the New Session dialog's Frontend icon", () => {
      expect(sessionIcon({ frontend_id: "chat" })).toBe(MessageSquare);
      expect(sessionIcon({ frontend_id: "canvas" })).toBe(LayoutDashboard);
      expect(sessionIcon({ frontend_id: "someone-else" })).toBe(Puzzle);
   });
});
