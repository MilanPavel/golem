import { Markdown } from "../features/chat/markdown-view.tsx";

const REPLY = [
  "# A title in a reply",
  "",
  "Golem reads the file, then tells you what it found in plain words.",
  "",
  "## A section",
  "",
  "The text is a calm serif, and **bold** and `code` stay readable.",
  "",
  "### A small heading",
  "",
  "- the first thing",
  "- the second thing",
  "",
  "```ts",
  "export const clamp = (n: number) => Math.min(Math.max(n, 0), 1);",
  "```",
].join("\n");

const STEPS = [
  ["s", "Small (default)"],
  ["m", "Medium"],
  ["l", "Large"],
] as const;

/** One reply, your message and a session row at each text size. The size is set on a wrapper here; the app sets it on `<html>`. */
export function TypeScaleGallery({ theme }: { theme: string }) {
  return (
    <section className="mt-6" id={`${theme === "kiln" ? "kiln-" : ""}type-scale`}>
      <h3 className="mb-2 font-mono text-xs text-faint">Text sizes</h3>
      <div className="flex flex-wrap gap-4">
        {STEPS.map(([step, label]) => (
          <div
            key={step}
            role="region"
            aria-label={`${label}, ${theme}`}
            data-text-size={step === "s" ? undefined : step}
            className="min-w-0 flex-1 basis-80 rounded-lg border border-line bg-bg p-4"
          >
            <p className="mb-3 text-meta text-faint">{label}</p>
            <div className="mb-3 flex justify-end">
              <div className="rounded-lg rounded-br-xs bg-slip px-3.5 py-2.5 text-chat">Why do these requests slow down?</div>
            </div>
            <div className="prose">
              <Markdown text={REPLY} />
            </div>
            <div className="mt-4 rounded-md bg-surface px-2.5 py-1.5">
              <p className="text-row text-ink">Fix the retry delay</p>
              <p className="text-row-meta text-faint">golem · 4 min ago</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
