import { LayoutTemplate, MessageSquare, Shapes } from "lucide-react";
import { describe, expect, it } from "vitest";
import { sessionIcon } from "./HitRow";

describe("sessionIcon", () => {
   it("shows the Frontend the Session uses", () => {
      expect(sessionIcon({ frontend_id: "chat" })).toBe(MessageSquare);
      expect(sessionIcon({ frontend_id: "canvas" })).toBe(Shapes);
      expect(sessionIcon({ frontend_id: "someone-else" })).toBe(LayoutTemplate);
   });
});
