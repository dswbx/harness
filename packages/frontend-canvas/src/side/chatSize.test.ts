import { describe, expect, it } from "vitest";
import { CHAT_MIN, chatSizeStore, fitChatSize } from "./chatSize";

describe("fitChatSize", () => {
   it("keeps the card between the least size and the board", () => {
      const room = { w: 1000, h: 700 };
      expect(fitChatSize({ w: 500, h: 400 }, room, 12)).toEqual({ w: 500, h: 400 });
      expect(fitChatSize({ w: 10, h: 10 }, room, 12)).toEqual(CHAT_MIN);
      expect(fitChatSize({ w: 5000, h: 5000 }, room, 12)).toEqual({ w: 976, h: 676 });
   });
});

describe("chatSizeStore", () => {
   it("reads the default for missing or bad data", () => {
      expect(chatSizeStore.get()).toEqual({ w: 380, h: 500 });
   });
});
