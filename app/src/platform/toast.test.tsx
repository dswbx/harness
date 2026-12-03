import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Announcement, ToastProvider, useAnnounce } from "./toast";

afterEach(() => {
   cleanup();
   vi.useRealTimers();
});

let announcer: ReturnType<typeof useAnnounce>;
function Grab() {
   announcer = useAnnounce();
   return null;
}

const setup = () =>
   render(
      <ToastProvider>
         <Grab />
      </ToastProvider>,
   );

describe("announcements with actions", () => {
   it("shows one button per action; a button runs it and closes the toast", () => {
      setup();
      const later = vi.fn();
      const review = vi.fn();
      act(() =>
         announcer.announce({
            key: "k",
            title: "Agent updates · 2",
            text: "Claude 1.2.0 · Codex 0.10.0",
            actions: [
               { label: "Review", run: review },
               { label: "Later", run: later },
            ],
         }),
      );
      const card = screen.getByRole("status");
      expect(card.textContent).toContain("Agent updates · 2");
      // Not one click target: a click on the text runs nothing.
      fireEvent.click(screen.getByText("Claude 1.2.0 · Codex 0.10.0"));
      expect(review).not.toHaveBeenCalled();
      expect(later).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Later" }));
      expect(later).toHaveBeenCalledOnce();
      expect(review).not.toHaveBeenCalled();
      expect(screen.queryByRole("status")).toBeNull();
   });

   it("sticky stays past the usual time; a plain one goes", () => {
      vi.useFakeTimers();
      setup();
      const a = (key: string, sticky?: boolean): Announcement => ({
         key,
         title: key,
         text: "t",
         sticky,
         actions: [{ label: "Go", run: () => {} }],
      });
      act(() => {
         announcer.announce(a("plain"));
         announcer.announce(a("sticky", true));
      });
      expect(screen.getAllByRole("status")).toHaveLength(2);
      act(() => vi.advanceTimersByTime(60_000));
      expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual([
         expect.stringContaining("sticky"),
      ]);
      act(() => announcer.withdraw("sticky"));
      expect(screen.queryByRole("status")).toBeNull();
   });

   it("one action without `actions` keeps the whole card as its target", () => {
      setup();
      const open = vi.fn();
      act(() =>
         announcer.announce({
            key: "turn",
            title: "Fix login",
            text: "Finished",
            action: { label: "Open", run: open },
         }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Open Fix login" }));
      expect(open).toHaveBeenCalledOnce();
   });
});
