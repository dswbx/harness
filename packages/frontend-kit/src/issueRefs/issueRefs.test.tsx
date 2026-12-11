import {
   type IssueSearch,
   issueToNewTask,
   type LinearIssue,
   type LinearIssueEntry,
   type LinearStatus,
   type TaskSummary,
} from "@harness/api";
import { TooltipProvider } from "@harness/ui";
import {
   act,
   cleanup,
   fireEvent,
   render,
   renderHook,
   screen,
   waitFor,
   within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "../markdown/Markdown";
import { IssueMenuPopup, PrMenuPopup } from "../prompt/PromptMenu";
import { prMenuRows, prMenuState } from "../prRefs/prMenu";
import type { PrRefs } from "../prRefs/prRefs";
import { OpenTask } from "../tasks/openTask";
import { issueMenuQuery, useIssueMenu } from "./issueMenu";
import {
   IssueCardBody,
   IssueChip,
   IssueRefProvider,
   type IssueRefs,
   type IssueRefsApi,
   useIssueRefs,
} from "./issueRefs";

afterEach(cleanup);

const issue = (n: number, title: string, rest: Partial<LinearIssue> = {}): LinearIssue => ({
   identifier: `ACM-${n}`,
   title,
   url: `https://linear.app/acme/issue/ACM-${n}/a-slug`,
   state: { name: "In Progress", type: "started", color: "#f2c94c" },
   priority: 2,
   priority_label: "High",
   assignee: "Kim Lee",
   project: "Widgets",
   team: { key: "ACM", name: "Acme" },
   labels: [{ name: "Bug", color: "#eb5757" }],
   description: "Fix the **widget**.\n\n- step one",
   updated_at: "2026-01-01T00:00:00Z",
   ...rest,
});
const ISSUES = [issue(7, "Fix the widget"), issue(8, "Paint the shed")];

const status = (over: Partial<LinearStatus> = {}): LinearStatus => ({
   connected: true,
   source: "keychain",
   workspace: { name: "Acme", url_key: "acme" },
   user: "Kim Lee",
   teams: [{ key: "ACM", name: "Acme" }],
   settings: { prefixes: ["ACM"], issue_context: true, agent_tools: true },
   error: null,
   ...over,
});

function fakeApi(o: { status?: LinearStatus; tasks?: TaskSummary[] } = {}) {
   const changed = new Set<() => void>();
   // A stable list, as the real store's.
   const tasks = o.tasks ?? [];
   const api = {
      linearStatus: vi.fn(async () => o.status ?? status()),
      lookupIssues: vi.fn(async (keys: string[]) =>
         keys.map((k): LinearIssueEntry => {
            const i = ISSUES.find((x) => x.identifier === k);
            return i ? { status: "found", issue: i } : { status: "missing" };
         }),
      ),
      searchIssues: vi.fn(async () => ISSUES),
      onLinearChanged: vi.fn(async (cb: () => void) => {
         changed.add(cb);
         return () => void changed.delete(cb);
      }),
      taskStore: { peek: () => tasks, subscribe: () => () => {} },
      createTask: vi.fn(async () => ({ id: "t9" })),
   };
   return {
      api: api as unknown as IssueRefsApi & typeof api,
      fire: () => changed.forEach((f) => f()),
   };
}

const view = (node: ReactNode, api: IssueRefsApi | null, openTask?: (id: string) => void) =>
   render(
      <TooltipProvider>
         <OpenTask.Provider value={openTask ?? null}>
            {api ? <IssueRefProvider api={api}>{node}</IssueRefProvider> : node}
         </OpenTask.Provider>
      </TooltipProvider>,
   );
/** The chip once `ok` holds for it (the element changes as the entry loads). */
const chipOf = (ok: (el: HTMLElement) => boolean) =>
   waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-issue-chip]");
      if (!el || !ok(el)) throw new Error(`chip: ${el?.outerHTML}`);
      return el;
   });
const hasText = (t: string) => (el: HTMLElement) => el.textContent === t;

describe("IssueChip", () => {
   it("found: a link with state icon, key and title", async () => {
      const { api } = fakeApi();
      view(<IssueChip issueKey="ACM-7" />, api);
      const chip = await chipOf(hasText("ACM-7Fix the widget"));
      expect(chip.tagName).toBe("A");
      expect(chip.getAttribute("href")).toBe(ISSUES[0]!.url);
      expect(chip.getAttribute("target")).toBe("_blank");
      expect(chip.querySelector("svg")).not.toBeNull();
   });

   it("loading: a gray dot and the key", async () => {
      const { api } = fakeApi();
      api.lookupIssues.mockReturnValue(new Promise(() => {}));
      view(<IssueChip issueKey="ACM-7" />, api);
      await waitFor(() => expect(api.lookupIssues).toHaveBeenCalled());
      const chip = await chipOf(hasText("ACM-7"));
      expect(chip.querySelector("span.rounded-full")).not.toBeNull();
   });

   it("missing: key only, dashed border", async () => {
      const { api } = fakeApi();
      view(<IssueChip issueKey="ACM-404" />, api);
      const chip = await chipOf((el) => el.className.includes("border-dashed"));
      expect(chip.textContent).toBe("ACM-404");
      expect(chip.getAttribute("aria-label")).toBe("ACM-404, not found in Linear");
   });

   it("no URL (bare key, no workspace): the chip can still take focus for its popover", async () => {
      const { api } = fakeApi({ status: status({ connected: false, workspace: null }) });
      view(<IssueChip issueKey="ACM-7" />, api);
      const chip = await chipOf((el) => el.getAttribute("aria-haspopup") === "dialog");
      expect(chip.hasAttribute("href")).toBe(false);
      expect(chip.getAttribute("tabindex")).toBe("0");
      expect(chip.getAttribute("role")).toBe("button");
      fireEvent.keyDown(chip, { key: "Enter" });
      expect((await screen.findByRole("dialog")).textContent).toContain("Connect Linear");
   });

   it("not connected: the key, never looked up; its popover says to connect", async () => {
      const { api } = fakeApi({ status: status({ connected: false, workspace: null }) });
      view(<IssueChip issueKey="ACM-7" url={ISSUES[0]!.url} />, api);
      // Once the status is in, the chip has a popover.
      const chip = await chipOf((el) => el.getAttribute("aria-haspopup") === "dialog");
      expect(chip.textContent).toBe("ACM-7");
      fireEvent.click(chip);
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain("Connect Linear in Settings › Integrations");
      expect(api.lookupIssues).not.toHaveBeenCalled();
   });

   it("without a provider: the fallback, else a link chip for a URL, else the text", () => {
      view(<IssueChip issueKey="ACM-7" fallback={<b>up</b>} />, null);
      expect(screen.getByText("up").tagName).toBe("B");
      cleanup();
      view(<IssueChip issueKey="ACM-7" raw="ACM-7" />, null);
      expect(document.body.textContent).toBe("ACM-7");
      cleanup();
      view(<IssueChip issueKey="ACM-7" url={ISSUES[0]!.url} />, null);
      expect(document.querySelector("[data-link-chip]")).not.toBeNull();
   });

   it("LinearChanged drops the cache and reads the status again", async () => {
      const { api, fire } = fakeApi();
      view(<IssueChip issueKey="ACM-7" />, api);
      await waitFor(() => expect(api.lookupIssues).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(api.onLinearChanged).toHaveBeenCalled());
      await act(async () => fire());
      await waitFor(() => expect(api.linearStatus).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(api.lookupIssues).toHaveBeenCalledTimes(2));
   });
});

describe("IssueRefProvider", () => {
   it("LinearChanged during a lookup: the old reply is dropped, the chip asks again", async () => {
      const { api, fire } = fakeApi();
      const answers: ((e: LinearIssueEntry[]) => void)[] = [];
      api.lookupIssues.mockImplementation(
         () => new Promise<LinearIssueEntry[]>((r) => answers.push(r)),
      );
      view(<IssueChip issueKey="ACM-7" />, api);
      await waitFor(() => expect(api.lookupIssues).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(api.onLinearChanged).toHaveBeenCalled());
      await act(async () => fire());
      await waitFor(() => expect(api.lookupIssues).toHaveBeenCalledTimes(2));
      await act(async () => answers[0]?.([{ status: "found", issue: issue(7, "Old title") }]));
      await act(async () => answers[1]?.([{ status: "found", issue: ISSUES[0]! }]));
      await chipOf(hasText("ACM-7Fix the widget"));
   });

   it("LinearChanged drops cached searches", async () => {
      const { api, fire } = fakeApi();
      let refs: IssueRefs | null = null;
      const Grab = () => {
         refs = useIssueRefs();
         return null;
      };
      view(<Grab />, api);
      await waitFor(() => expect(api.onLinearChanged).toHaveBeenCalled());
      await refs!.search.get("widget");
      expect(refs!.search.peek("widget")).toEqual(ISSUES);
      await act(async () => fire());
      expect(refs!.search.peek("widget")).toBeUndefined();
   });

   it("Linear unreachable: reads the status again after 10 s, doubling, until it works", async () => {
      vi.useFakeTimers();
      try {
         const offline = status({ workspace: null, teams: [], error: "Linear: offline" });
         const { api } = fakeApi();
         api.linearStatus.mockResolvedValue(offline);
         const { unmount } = view(<IssueChip issueKey="ACM-7" />, api);
         await act(() => vi.advanceTimersByTimeAsync(0));
         expect(api.linearStatus).toHaveBeenCalledTimes(1);
         await act(() => vi.advanceTimersByTimeAsync(9_999));
         expect(api.linearStatus).toHaveBeenCalledTimes(1);
         await act(() => vi.advanceTimersByTimeAsync(1));
         expect(api.linearStatus).toHaveBeenCalledTimes(2);
         expect(api.linearStatus).toHaveBeenLastCalledWith(true);
         await act(() => vi.advanceTimersByTimeAsync(20_000));
         expect(api.linearStatus).toHaveBeenCalledTimes(3);
         api.linearStatus.mockResolvedValue(status());
         await act(() => vi.advanceTimersByTimeAsync(40_000));
         expect(api.linearStatus).toHaveBeenCalledTimes(4);
         await act(() => vi.advanceTimersByTimeAsync(300_000));
         expect(api.linearStatus).toHaveBeenCalledTimes(4);
         // Unmounted: no more checks.
         api.linearStatus.mockResolvedValue(offline);
         unmount();
         await act(() => vi.advanceTimersByTimeAsync(300_000));
         expect(api.linearStatus).toHaveBeenCalledTimes(4);
      } finally {
         vi.useRealTimers();
      }
   });

   it("status read fails: chips show as not connected, not loading, and the status is read again", async () => {
      vi.useFakeTimers();
      try {
         const { api } = fakeApi();
         api.linearStatus.mockRejectedValueOnce(new Error("offline"));
         view(<IssueChip issueKey="ACM-7" />, api);
         await act(() => vi.advanceTimersByTimeAsync(0));
         const chip = document.querySelector<HTMLElement>("[data-issue-chip]")!;
         expect(chip.textContent).toBe("ACM-7");
         expect(chip.querySelector("span.rounded-full")).toBeNull();
         expect(chip.getAttribute("aria-haspopup")).toBe("dialog");
         expect(api.lookupIssues).not.toHaveBeenCalled();
         await act(() => vi.advanceTimersByTimeAsync(10_000));
         expect(api.linearStatus).toHaveBeenCalledTimes(2);
         await act(() => vi.advanceTimersByTimeAsync(100));
         expect(document.querySelector("[data-issue-chip]")!.textContent).toBe(
            "ACM-7Fix the widget",
         );
      } finally {
         vi.useRealTimers();
      }
   });

   it("a failed lookup is retried after its backoff while the chip is shown", async () => {
      vi.useFakeTimers();
      try {
         const { api } = fakeApi();
         api.lookupIssues.mockRejectedValueOnce(new Error("offline"));
         view(<IssueChip issueKey="ACM-7" />, api);
         await act(() => vi.advanceTimersByTimeAsync(0));
         await act(() => vi.advanceTimersByTimeAsync(100));
         expect(api.lookupIssues).toHaveBeenCalledTimes(1);
         expect(document.querySelector("[data-issue-chip]")!.textContent).toBe("ACM-7");
         await act(() => vi.advanceTimersByTimeAsync(5_100));
         expect(api.lookupIssues).toHaveBeenCalledTimes(2);
         expect(document.querySelector("[data-issue-chip]")!.textContent).toBe(
            "ACM-7Fix the widget",
         );
      } finally {
         vi.useRealTimers();
      }
   });

   it("keeps the prefixes array while a status read gives the same prefixes", async () => {
      vi.useFakeTimers();
      try {
         const { api } = fakeApi();
         api.linearStatus.mockResolvedValue(status({ error: "Linear: offline" }));
         const seen = new Set<readonly string[]>();
         const Grab = () => {
            const p = useIssueRefs()?.prefixes;
            if (p?.length) seen.add(p);
            return null;
         };
         view(<Grab />, api);
         await act(() => vi.advanceTimersByTimeAsync(0));
         await act(() => vi.advanceTimersByTimeAsync(30_000));
         expect(api.linearStatus).toHaveBeenCalledTimes(3);
         expect(seen.size).toBe(1);
      } finally {
         vi.useRealTimers();
      }
   });

   it("a rejected key is not checked again", async () => {
      vi.useFakeTimers();
      try {
         const { api } = fakeApi({
            status: status({ connected: false, workspace: null, error: "Linear: rejected" }),
         });
         view(<IssueChip issueKey="ACM-7" />, api);
         await act(() => vi.advanceTimersByTimeAsync(300_000));
         expect(api.linearStatus).toHaveBeenCalledTimes(1);
      } finally {
         vi.useRealTimers();
      }
   });
});

describe("IssuePopover", () => {
   it("shows the card and imports the issue as a task, then opens it", async () => {
      const { api } = fakeApi();
      const open = vi.fn();
      view(<IssueChip issueKey="ACM-7" />, api, open);
      const chip = await chipOf(hasText("ACM-7Fix the widget"));
      fireEvent.click(chip);
      const dialog = await screen.findByRole("dialog", { name: "ACM-7: Fix the widget" });
      const d = within(dialog);
      expect(dialog.textContent).toContain("Acme / Acme");
      // The state shows once, as the header icon.
      expect(d.getAllByRole("img", { name: "In Progress" })).toHaveLength(1);
      expect(d.queryByText("In Progress")).toBeNull();
      for (const fact of ["High", "Kim Lee", "Widgets", "Bug"])
         expect(d.getAllByText(fact).length).toBeGreaterThan(0);
      // The description without its Markdown marks.
      expect(dialog.textContent).toContain("Fix the widget.\nstep one");
      expect(d.getByRole("button", { name: "Open in Linear" })).toBeTruthy();
      expect(d.getByRole("button", { name: "Copy link" })).toBeTruthy();
      fireEvent.click(d.getByRole("button", { name: "Import as task" }));
      await waitFor(() => expect(open).toHaveBeenCalledWith("t9"));
      expect(api.createTask).toHaveBeenCalledWith(issueToNewTask(ISSUES[0]!));
   });

   it("offers the Task that already links the issue", async () => {
      const linked = { id: "t3", upstream: { url: ISSUES[0]!.url, label: null } } as TaskSummary;
      const { api } = fakeApi({ tasks: [linked] });
      const open = vi.fn();
      view(<IssueChip issueKey="ACM-7" />, api, open);
      const chip = await chipOf(hasText("ACM-7Fix the widget"));
      fireEvent.click(chip);
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Open task t3" }));
      expect(open).toHaveBeenCalledWith("t3");
      expect(within(dialog).queryByRole("button", { name: "Import as task" })).toBeNull();
   });
});

describe("Markdown", () => {
   it("renders bare keys and Linear URLs in a message as issue chips", async () => {
      const { api } = fakeApi();
      view(<Markdown>{`see ACM-7 and ${ISSUES[1]!.url}, not OPS-1`}</Markdown>, api);
      await waitFor(() => expect(document.querySelectorAll("[data-issue-chip]").length).toBe(2));
      await waitFor(() => expect(document.body.textContent).toContain("ACM-8Paint the shed"));
      expect(document.body.textContent).toContain("not OPS-1");
   });
});

/** Issue refs whose search the test settles by hand, per query. */
function fakeRefs(connected = true) {
   const calls = new Map<string, (issues: LinearIssue[]) => void>();
   const cache = new Map<string, LinearIssue[]>();
   const search: IssueSearch = {
      peek: (q) => cache.get(q ?? ""),
      clear: () => cache.clear(),
      get: vi.fn(
         (q: string | null) =>
            new Promise<LinearIssue[]>((resolve) =>
               calls.set(q ?? "", (issues) => {
                  cache.set(q ?? "", issues);
                  resolve(issues);
               }),
            ),
      ),
   };
   const refs = {
      search,
      connected,
      prefixes: ["ACM"],
      status: status({ connected }),
      workspace: null,
      tasks: null,
   } as unknown as IssueRefs;
   return { refs, search, calls };
}

const OTHER = issue(3, "Another team", { identifier: "OPS-3" });

describe("issueMenuQuery", () => {
   it("a configured prefix in upper case, a dash, then word characters", () => {
      expect(issueMenuQuery("ACM-", ["acm"])).toEqual({ prefix: "ACM", query: "" });
      expect(issueMenuQuery("ACM-54", ["ACM"])).toEqual({ prefix: "ACM", query: "54" });
      expect(issueMenuQuery("ACM-shed", ["ACM"])).toEqual({ prefix: "ACM", query: "shed" });
      for (const t of ["acm-", "OPS-", "XACM-", "ACM", "ACM-1.", "#", "acme/w#1"])
         expect(issueMenuQuery(t, ["ACM"]), t).toBeNull();
   });
});

describe("useIssueMenu", () => {
   it("none without Linear, for another token, or with nothing found", async () => {
      expect(
         renderHook(() => useIssueMenu("ACM-", fakeRefs(false).refs)).result.current,
      ).toBeNull();
      expect(renderHook(() => useIssueMenu("ACM-", null)).result.current).toBeNull();
      const { refs, calls } = fakeRefs();
      expect(renderHook(() => useIssueMenu("#", refs)).result.current).toBeNull();
      expect(renderHook(() => useIssueMenu("OPS-", refs)).result.current).toBeNull();
      const { result } = renderHook(() => useIssueMenu("ACM-zzz", refs));
      await waitFor(() => expect(calls.has("zzz")).toBe(true));
      await act(async () => calls.get("zzz")!([OTHER]));
      expect(result.current).toBeNull();
   });

   it("empty: the user's issues, then a search for the prefix, the team's only; digits narrow and look up", async () => {
      const { refs, search, calls } = fakeRefs();
      const { result, rerender } = renderHook(({ t }) => useIssueMenu(t, refs), {
         initialProps: { t: "ACM-" },
      });
      expect(result.current).toEqual({ prefix: "ACM", query: "", issues: [], loading: true });
      await waitFor(() => expect(calls.has("ACM")).toBe(true));
      expect(search.get).toHaveBeenCalledWith(null);
      const seventy = issue(70, "Seventy");
      await act(async () => {
         calls.get("")!([...ISSUES, OTHER]);
         calls.get("ACM")!([ISSUES[1]!, seventy]);
      });
      expect(result.current?.issues.map((i) => i.identifier)).toEqual(["ACM-7", "ACM-8", "ACM-70"]);
      rerender({ t: "ACM-7" });
      // The last rows narrow at once while the lookup runs.
      expect(result.current).toMatchObject({ query: "7", loading: true });
      expect(result.current?.issues.map((i) => i.identifier)).toEqual(["ACM-7", "ACM-70"]);
      await waitFor(() => expect(calls.has("ACM-7")).toBe(true));
      await act(async () => calls.get("ACM-7")!([ISSUES[0]!]));
      expect(result.current).toMatchObject({ loading: false });
      expect(result.current?.issues.map((i) => i.identifier)).toEqual(["ACM-7", "ACM-70"]);
   });

   it("text after the dash searches for it, kept to the team", async () => {
      const { refs, calls } = fakeRefs();
      const { result } = renderHook(() => useIssueMenu("ACM-shed", refs));
      await waitFor(() => expect(calls.has("shed")).toBe(true));
      await act(async () => calls.get("shed")!([OTHER, ISSUES[1]!]));
      expect(result.current).toEqual({
         prefix: "ACM",
         query: "shed",
         issues: [ISSUES[1]],
         loading: false,
      });
   });
});

describe("issue menu popup", () => {
   it("header names the team; rows pick by index", () => {
      const onPick = vi.fn();
      render(
         <TooltipProvider>
            <IssueMenuPopup
               menu={{ prefix: "ACM", query: "", issues: ISSUES, loading: false }}
               sel={0}
               onSelect={() => {}}
               onPick={onPick}
            />
         </TooltipProvider>,
      );
      const list = screen.getByRole("listbox", { name: "Linear issues" });
      expect(screen.getByText("Linear issues · ACM")).toBeTruthy();
      expect(screen.getByText("assigned to you first")).toBeTruthy();
      fireEvent.click(within(list).getAllByRole("option")[1]!);
      expect(onPick).toHaveBeenCalledWith(1);
   });
});

describe("# menu", () => {
   it("lists pull requests only", () => {
      const prRefs = {
         ctx: { sessionRepo: { owner: "acme", name: "widgets" }, knownRepos: [] },
         me: null,
      } as unknown as PrRefs;
      const state = prMenuState("#", prRefs.ctx)!;
      const pr = {
         state,
         rows: prMenuRows(
            state,
            [
               {
                  repo: { owner: "acme", name: "widgets" },
                  number: 3,
                  title: "Add a widget",
                  author: "me",
                  state: "open",
                  checks: "none",
                  checks_passed: 0,
                  checks_total: 0,
                  additions: 1,
                  deletions: 1,
                  changed_files: 1,
                  updated_at: "2026-01-01T00:00:00Z",
                  url: "https://github.com/acme/widgets/pull/3",
               },
            ],
            null,
            null,
         ),
         loading: false,
      };
      const onPick = vi.fn();
      render(
         <TooltipProvider>
            <PrMenuPopup menu={pr} refs={prRefs} sel={0} onSelect={() => {}} onPick={onPick} />
         </TooltipProvider>,
      );
      expect(screen.getAllByRole("listbox").map((l) => l.getAttribute("aria-label"))).toEqual([
         "Pull requests",
      ]);
      expect(screen.queryByText(/Linear issues/)).toBeNull();
      fireEvent.click(screen.getByRole("option"));
      expect(onPick).toHaveBeenCalledWith(0);
   });
});

describe("IssueCardBody fill", () => {
   // jsdom has no layout: fake the resize observer and the sizes it measures.
   const fakeLayout = (descHeight: number) => {
      vi.stubGlobal(
         "ResizeObserver",
         class {
            constructor(private cb: () => void) {}
            observe() {
               this.cb();
            }
            disconnect() {}
         },
      );
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
         this: HTMLElement,
      ) {
         return this.className.includes("min-h-0 flex-1") ? descHeight : 500;
      });
      vi.spyOn(window, "getComputedStyle").mockReturnValue({
         lineHeight: "10px",
         fontSize: "10px",
      } as CSSStyleDeclaration);
   };
   afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
   });

   it("title, header and chips never shrink; the description shows only whole lines", () => {
      fakeLayout(25);
      const { container } = render(
         <IssueCardBody issue={issue(1, "Fix the widget")} lines={4} footer fill />,
      );
      expect(screen.getByText("Fix the widget").className).toMatch(/line-clamp-2.*shrink-0/);
      expect(container.querySelector("p")?.getAttribute("data-lines")).toBe("2");
   });

   it("hides the description when no whole line fits", () => {
      fakeLayout(9);
      const { container } = render(
         <IssueCardBody issue={issue(1, "Fix the widget")} lines={4} footer fill />,
      );
      expect(container.querySelector("p")).toBeNull();
      expect(screen.getByText("Fix the widget")).toBeTruthy();
   });

   it("without fill the description keeps `lines`", () => {
      const { container } = render(<IssueCardBody issue={issue(1, "T")} lines={5} />);
      expect(container.querySelector("p")?.getAttribute("data-lines")).toBe("5");
   });
});
