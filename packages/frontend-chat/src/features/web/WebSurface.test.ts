import { describe, expect, it } from "vitest";
import { bridgeLocation } from "./WebSurface";

const frame = {} as Window;
const other = {} as Window;
const URL_ = "http://localhost:41000/";
const msg = { harness: "app", type: "location", href: "http://localhost:41000/a", title: "A" };

describe("bridgeLocation", () => {
   it("takes a location message from the frame's window and the URL's origin", () => {
      expect(
         bridgeLocation(
            { data: msg, origin: "http://localhost:41000", source: frame },
            frame,
            URL_,
         ),
      ).toEqual({ href: "http://localhost:41000/a", title: "A" });
   });
   it("ignores another window, another origin, or another message", () => {
      const at = (o: Partial<{ data: unknown; origin: string; source: Window }>) =>
         bridgeLocation(
            { data: msg, origin: "http://localhost:41000", source: frame, ...o } as never,
            frame,
            URL_,
         );
      expect(at({ source: other })).toBeNull();
      expect(at({ origin: "http://localhost:41001" })).toBeNull();
      expect(at({ origin: "null" })).toBeNull();
      expect(at({ data: { ...msg, harness: "x" } })).toBeNull();
      expect(at({ data: { ...msg, href: 3 } })).toBeNull();
      expect(at({ data: null })).toBeNull();
      expect(bridgeLocation({ data: msg, origin: "", source: null }, null, URL_)).toBeNull();
   });
});
