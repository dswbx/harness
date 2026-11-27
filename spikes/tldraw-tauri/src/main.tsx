import { report } from "./report";
import { createRoot } from "react-dom/client";
import { type Editor, Tldraw } from "tldraw";
import "tldraw/tldraw.css";
import { invoke } from "@tauri-apps/api/core";
import { assetUrls } from "./assets";

let editor: Editor | null = null;

// `licenseManager` is marked @internal on Editor; read it loosely.
type LM = { state: { get(): string }; isDevelopment: boolean };
function licenseInfo(): string {
   const lm = (editor as unknown as { licenseManager?: LM } | null)?.licenseManager;
   if (!lm) return "licenseManager=unreachable";
   return `license.state=${lm.state.get()} isDevelopment=${lm.isDevelopment}`;
}

function el(sel: string): string {
   const node = document.querySelector<HTMLElement>(sel);
   if (!node) return `${sel}=missing`;
   const cs = getComputedStyle(node);
   return `${sel}=${node.offsetWidth}x${node.offsetHeight} display=${cs.display} visibility=${cs.visibility}`;
}

function check(label: string) {
   const watermarks = [...document.querySelectorAll("[class*='watermark']")].map(
      (n) => `${n.tagName.toLowerCase()}.${n.className}`,
   );
   const gate = document.querySelector("[data-testid='tl-license-expired']") ? "present" : "absent";
   const shapes = editor ? editor.getCurrentPageShapes().length : "no editor";
   const text = document.body.innerText.slice(0, 200).replaceAll("\n", " | ");
   report(`[${label}] ${el(".tl-container")}`);
   report(`[${label}] ${el(".tl-canvas")}`);
   report(`[${label}] watermark=${JSON.stringify(watermarks)} licenseGate=${gate}`);
   report(
      `[${label}] shapes=${shapes} editor.isDisposed=${editor?.isDisposed} ${licenseInfo()} root.children=${document.getElementById("root")?.childElementCount}`,
   );
   report(`[${label}] body.innerText=${JSON.stringify(text)}`);
}

report(`assets=${assetUrls ? "self-hosted" : "default (cdn)"}`);

createRoot(document.getElementById("root") as HTMLElement).render(
   <div style={{ position: "fixed", inset: 0 }}>
      <Tldraw
         assetUrls={assetUrls}
         onMount={(e) => {
            editor = e;
            report(`onMount ${licenseInfo()}`);
         }}
      />
   </div>,
);

setTimeout(() => {
   if (!editor) return report("t=0.5s no editor");
   editor.createShape({ type: "geo", x: 100, y: 100, props: { geo: "rectangle", w: 200, h: 100 } });
   report(`t=0.5s created geo shape; shapes=${editor.getCurrentPageShapes().length}`);
}, 500);
for (const s of [1, 4, 7, 12]) setTimeout(() => check(`t=${s}s`), s * 1000);
setTimeout(() => {
   report("t=13s quit");
   invoke("quit");
}, 13000);
