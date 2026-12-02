import type { SessionApi } from "@harness/api";

/** What a Terminal body needs of the Session (ADR 0017). */
export type TerminalApi = Pick<
   SessionApi,
   "terminalAttach" | "terminalInput" | "terminalResize" | "terminalAck"
>;

/** Lets the owner of a Terminal body fit it, restart its shell and focus it. */
export type TerminalHandle = {
   fit: () => void;
   restart: () => void;
   focus: () => void;
   blur: () => void;
};

export type TerminalViewProps = {
   api: TerminalApi;
   /** The Terminal tab to attach to (`SessionApi.terminalOpen`). */
   id: number;
   /** Shown: fits and takes the focus when it becomes visible. Hidden, it stays mounted (the screen is kept). */
   visible: boolean;
   onHandle?: (id: number, h: TerminalHandle | null) => void;
   /** Output arrived while it is not shown. */
   onActivity?: (id: number) => void;
   /** Cmd+T, Cmd+W and Cmd+1..9 while it has focus (tabs). Without it, xterm gets those keys. */
   onShortcut?: (key: "t" | "w" | number) => void;
   /** Classes of the outer box (default: fills its positioned parent, with a small padding). */
   className?: string;
   /**
    * The zoom of a CSS transform around it (a canvas), default 1. xterm maps the mouse with its own
    * cell size, which a transform does not change, so selection is off at any zoom but 1. With
    * `scale`, xterm draws at `fontSize × scale` inside a box scaled by `1 / scale`: on screen it is
    * at 1 again. Change it when the zoom stops, not on every frame (it refits).
    */
   scale?: number;
   /** Take the focus when it is shown (default true). */
   autoFocus?: boolean;
};
