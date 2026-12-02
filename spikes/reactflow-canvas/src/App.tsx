import { ReactFlowProvider } from "@xyflow/react";
import { Canvas } from "./Canvas";
import { StylePanel } from "./ui/StylePanel";
import { AreaToast, DebugPanel, ZoomControls } from "./ui/Panels";
import { Toolbar } from "./ui/Toolbar";

export function App() {
  return (
    <ReactFlowProvider>
      <div className="fixed inset-0 bg-background text-foreground">
        <Canvas />
        <div className="ui-layer pointer-events-none absolute inset-0">
          <Toolbar />
          <StylePanel />
          <ZoomControls />
          <DebugPanel />
          <AreaToast />
        </div>
      </div>
    </ReactFlowProvider>
  );
}
