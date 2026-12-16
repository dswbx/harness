import { describe, expect, it, vi } from "vitest";
import type { PrDetails } from "../generated";
import { createPrDetailsStore } from "./prDetails";

// Made-up PR details.

const key = { repo: { owner: "acme", name: "widgets" }, number: 3 };
const details: PrDetails = {
   body: "Adds a button.",
   base_ref: "main",
   head_ref: "kim/button",
   review_decision: null,
   reviews: [],
   checks: [],
   labels: [],
   linked_issues: [],
};
const flush = () => new Promise((r) => setTimeout(r));

describe("createPrDetailsStore", () => {
   it("fetches once per TTL, then again", async () => {
      let t = 0;
      const prDetails = vi.fn(async () => details);
      const store = createPrDetailsStore({ prDetails }, { ttl: 100, now: () => t });
      expect(store.peek(key)).toEqual({ status: "loading" });
      store.request(key);
      store.request(key);
      await flush();
      expect(store.peek(key)).toEqual({ status: "found", details });
      store.request(key);
      expect(prDetails).toHaveBeenCalledTimes(1);
      t = 150;
      store.request(key);
      expect(prDetails).toHaveBeenCalledTimes(2);
   });

   it("a missing PR is missing; a failure is unavailable and tried again", async () => {
      const store = createPrDetailsStore({ prDetails: async () => null });
      store.request(key);
      await flush();
      expect(store.peek(key)).toEqual({ status: "missing" });
      const prDetails = vi.fn(() => Promise.reject(new Error("gh: offline")));
      const failing = createPrDetailsStore({ prDetails });
      failing.request(key);
      await flush();
      expect(failing.peek(key)).toEqual({ status: "unavailable" });
      failing.request(key);
      expect(prDetails).toHaveBeenCalledTimes(2);
   });
});
