import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { useIslandGap } from "./useIslandGap";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let gap = -1;
function Probe() {
   gap = useIslandGap();
   return null;
}

const root = document.documentElement;
afterEach(() => {
   root.classList.remove("islands", "overlay");
   root.style.removeProperty("--island-gap");
});

/** MutationObserver callbacks run as microtasks. */
const flush = () => act(() => Promise.resolve());

test("0 when flat, the CSS gap in islands, and follows the class", async () => {
   root.style.setProperty("--island-gap", "12px");
   act(() => createRoot(document.createElement("div")).render(<Probe />));
   expect(gap).toBe(0);
   root.classList.add("islands");
   await flush();
   expect(gap).toBe(12);
   root.classList.add("overlay");
   await flush();
   expect(gap).toBe(0);
});
