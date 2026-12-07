import { Button } from "../../ui/button.tsx";
import { CopyCommand } from "../../ui/copy-command.tsx";

const ADD_KEY_ADDRESS = "golem-app://add-key";

/** True inside the desktop app when it can take a key in a native dialog (it sets `window.__GOLEM_APP__.addKey`). */
export function canAddKey(source: unknown = (globalThis as { __GOLEM_APP__?: unknown }).__GOLEM_APP__): boolean {
  return typeof source === "object" && source !== null && (source as { addKey?: unknown }).addKey === true;
}

/**
 * Asks the app to add a key for a provider. Only the provider's name leaves the page: the app stops this
 * address before it loads, shows its own dialog, and the key never passes through the page.
 */
export function askAppForKey(provider: string, go: (address: string) => void = (address) => globalThis.location.assign(address)): void {
  if (!/^[A-Za-z0-9_-]+$/.test(provider)) return;
  go(`${ADD_KEY_ADDRESS}?provider=${encodeURIComponent(provider)}`);
}

/** The control that adds a key: "Add key…" inside the app, the terminal command outside it. */
export function AddKey({
  provider,
  inApp = canAddKey(),
  disabled = false,
  onAsked,
}: {
  provider: string;
  inApp?: boolean;
  disabled?: boolean;
  /** Runs after the app was asked. */
  onAsked?: () => void;
}) {
  if (!inApp) return <CopyCommand command={`golem auth set ${provider}`} />;
  return (
    <Button
      size="sm"
      kind="ink"
      disabled={disabled}
      onClick={() => {
        askAppForKey(provider);
        onAsked?.();
      }}
    >
      Add key…
    </Button>
  );
}

/** Under the terminal line, when `golem` is not on the PATH. Nothing inside the app, where there is no terminal step. */
export function NoGolemHint({ golemOnPath, inApp = canAddKey() }: { golemOnPath: boolean; inApp?: boolean }) {
  if (inApp || golemOnPath) return null;
  return (
    <p data-hint="no-golem-command" className="text-meta text-faint">
      No golem command? In the app, use Install the golem command in the menu bar menu.
    </p>
  );
}
