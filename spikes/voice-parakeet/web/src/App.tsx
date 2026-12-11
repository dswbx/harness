import { useEffect } from "react";
import { Canvas } from "./canvas/Canvas";
import { Chat } from "./chat/Chat";
import { connect, ws } from "./session";
import { TopBar } from "./TopBar";
import { AgentOutput } from "./timeline/AgentOutput";
import { TimelinePanel } from "./timeline/TimelinePanel";
import { useTimeline } from "./timeline/useTimeline";
import { EventLog } from "./transcript/EventLog";
import { Transcript } from "./transcript/Transcript";

const Panel = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="flex min-h-0 flex-col overflow-hidden rounded border bg-background">
    <h2 className="border-b px-3 py-1 text-xs uppercase tracking-wide text-muted-foreground">{title}</h2>
    <div className="min-h-0 flex-1">{children}</div>
  </section>
);

export function App() {
  const { items, markdown } = useTimeline();
  useEffect(() => {
    connect();
    return () => ws.close();
  }, []);

  return (
    <div className="flex h-screen flex-col">
      <TopBar />
      <main className="grid min-h-0 flex-1 grid-cols-2 grid-rows-[minmax(0,1fr)_minmax(0,1fr)] gap-2 p-2">
        <Panel title="Mini chat">
          <Chat />
        </Panel>
        <Panel title="Mini canvas">
          <Canvas />
        </Panel>
        <Panel title="Transcript">
          <Transcript />
        </Panel>
        <div className="grid min-h-0 grid-rows-2 gap-2">
          <Panel title="Timeline">
            <TimelinePanel items={items} />
          </Panel>
          <Panel title="Agent output">
            <AgentOutput markdown={markdown} />
          </Panel>
        </div>
      </main>
      <EventLog />
    </div>
  );
}
