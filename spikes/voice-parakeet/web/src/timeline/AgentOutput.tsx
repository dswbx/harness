export function AgentOutput({ markdown }: { markdown: string }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex justify-end border-b px-3 py-1">
        <button
          className="rounded border px-2 py-0.5 text-xs"
          onClick={() => void navigator.clipboard?.writeText(markdown)}
        >
          Copy
        </button>
      </div>
      <pre className="flex-1 overflow-auto whitespace-pre-wrap p-3 font-mono text-xs">
        {markdown || "Nothing yet."}
      </pre>
    </div>
  );
}
