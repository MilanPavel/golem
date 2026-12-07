import { Button } from "../../../ui/button.tsx";
import { Input } from "../../../ui/input.tsx";
import { Sheet } from "./sheet.tsx";

export type OmlxSettingsSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** golem's defaults for the `[omlx]` section. The daemon has no call that reads or writes them yet, so the sheet shows these and says so. */
export const OMLX_DEFAULTS = {
  address: "http://127.0.0.1:8000/v1",
  port: "8000",
  start: "When golem needs it",
  idle: "30 minutes, only when golem started it",
  keyEnv: "None",
  folder: "~/.omlx/models",
} as const;

function Field({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="font-medium">{label}</span>
      <Input readOnly value={value} className="font-mono" />
      <small className="text-meta text-faint">{note}</small>
    </label>
  );
}

/**
 * oMLX's settings, as the mock draws them: address and port, when golem starts it, when it stops it, the
 * variable that holds an API key, how many answers at once, and the models folder. The daemon has no call
 * for the `[omlx]` keys yet, so every field is read-only and the sheet names the file where they are set.
 */
export function OmlxSettingsSheet({ open, onOpenChange }: OmlxSettingsSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="oMLX settings" description="How golem talks to oMLX.">
      <div className="flex flex-col gap-4 text-sm">
        <p className="rounded-md bg-sunken px-3 py-2 text-muted">
          These are golem&apos;s defaults. golem can&apos;t change them from this page yet: set the keys of the [omlx] section in Settings › Config (base_url, port, start, idle_stop_minutes, api_key_env).
        </p>
        <Field label="Address" value={OMLX_DEFAULTS.address} note="Where oMLX listens on this Mac." />
        <Field label="Port" value={OMLX_DEFAULTS.port} note="The port golem gives oMLX when it starts it." />
        <Field label="Start" value={OMLX_DEFAULTS.start} note="Set it to manual if you start oMLX yourself." />
        <Field label="Stop after idle" value={OMLX_DEFAULTS.idle} note="0 keeps it running." />
        <Field label="API key" value={OMLX_DEFAULTS.keyEnv} note="The name of an environment variable. Only if you set a key in oMLX." />
        <Field label="At once" value="Up to 8 · set in oMLX" note="oMLX keeps its own queue." />
        <Field label="Models folder" value={OMLX_DEFAULTS.folder} note="Where oMLX looks for models." />
        <div className="flex gap-2">
          <Button
            size="sm"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Close
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
