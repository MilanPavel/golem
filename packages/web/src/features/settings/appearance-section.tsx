import { useId, type ReactNode } from "react";
import { ThemeSwitch } from "../../theme-switch.tsx";
import { setSessionRows, useSessionRows } from "../sessions/sessions-prefs.ts";
import {
  PROSE_STACK,
  UI_STACK,
  setFontProse,
  setFontUi,
  setTextSize,
  useFontProse,
  useFontUi,
  useTextSize,
  type FontProse,
  type FontUi,
  type TextSize,
} from "../../styles/fonts.ts";
import { Choice, ChatRow } from "./chat-controls.tsx";

const UI_LABELS: Record<FontUi, string> = { geist: "Geist (default)", system: "System" };
const PROSE_LABELS: Record<FontProse, string> = { literata: "Literata (default)", "system-serif": "System serif", same: "Same as interface" };
const SIZE_LABELS: Record<TextSize, string> = { s: "Small 15", m: "Medium 16", l: "Large 17" };

/** A font name drawn in its own font. "Same as interface" has no face of its own, so it keeps the page's. */
function Named({ text, stack }: { text: string; stack: string | null | undefined }) {
  return <span style={stack === undefined || stack === null ? undefined : { fontFamily: stack }}>{text}</span>;
}

/** A short reply as it looks with the chosen fonts and size: your message, a heading, a list and code. */
function Preview() {
  return (
    <figure aria-label="Preview" className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4">
      <p className="ml-auto w-fit max-w-full rounded-lg bg-clay-soft px-3 py-1.5 text-chat">Can you tidy my notes?</p>
      <div className="prose">
        <h3>Here is the plan</h3>
        <p>I will group the notes by trip and keep your own words.</p>
        <ul>
          <li>Porto weekend</li>
          <li>Lisbon in May</li>
        </ul>
        <pre>
          <code>mv notes/*.md Trips/</code>
        </pre>
      </div>
    </figure>
  );
}

/** Settings › Appearance: the theme, the fonts, the text size, the shape of a session row, a preview, and the desktop app. */
export function AppearanceSection({ app }: { app: ReactNode }) {
  const ui = useFontUi();
  const prose = useFontProse();
  const size = useTextSize();
  const rows = useSessionRows();
  const id = useId();
  return (
    <div className="flex max-w-column flex-col gap-6">
      <div>
        <ThemeSwitch />
        <ul className="mt-3 flex flex-col">
          <ChatRow setting="interface font" label="Interface font" labelId={`${id}-font-ui-label`} control={<Choice label="Interface font" value={ui} onPick={setFontUi} choices={(Object.keys(UI_LABELS) as FontUi[]).map((value) => ({ value, label: <Named text={UI_LABELS[value]} stack={UI_STACK[value]} /> }))} />}>
            Menus, Settings and your messages.
          </ChatRow>
          <ChatRow setting="response font" label="Response font" labelId={`${id}-font-prose-label`} control={<Choice label="Response font" value={prose} onPick={setFontProse} choices={(Object.keys(PROSE_LABELS) as FontProse[]).map((value) => ({ value, label: <Named text={PROSE_LABELS[value]} stack={value === "same" ? undefined : PROSE_STACK[value]} /> }))} />}>
            The replies golem writes.
          </ChatRow>
          <ChatRow setting="text size" label="Text size" labelId={`${id}-text-size-label`} control={<Choice label="Text size" value={size} onPick={setTextSize} choices={(["s", "m", "l"] as const).map((value) => ({ value, label: SIZE_LABELS[value] }))} />}>
            The chat only. Menus and Settings keep their size.
          </ChatRow>
          <ChatRow setting="session rows" label="Session rows" labelId={`${id}-session-rows-label`} control={<Choice label="Session rows" value={rows} onPick={setSessionRows} choices={[{ value: "one", label: "One line" }, { value: "two", label: "Two lines" }]} />}>
            Two lines show the folder under the title.
          </ChatRow>
        </ul>
      </div>
      <Preview />
      {app}
    </div>
  );
}
