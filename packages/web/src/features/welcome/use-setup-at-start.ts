import { pickerName, setupAtStart } from "@golem/view";
import { useEffect } from "react";
import { useConnection } from "../../store/connection-context.tsx";
import { useModelList, useNavigate, usePageActions, useRoute, useSessionList, useSetupStart } from "../../store/page-context.tsx";
import { welcomePath } from "../../store/router.ts";
import { startNoticeStore } from "../setup/index.ts";

/**
 * What the start does, once per page load: when connected and the model list is in, the
 * terminal's own rules decide. Guided setup opens `/welcome`, a default that is gone opens
 * `/welcome?step=model`, one ready model with no default becomes the default and leaves a
 * notice, and a setup that works changes nothing. On `/welcome` already, nothing moves.
 *
 * Only facts that say the user is new move anything: no default model chosen and no sessions.
 * A default that the list does not show is not such a fact. While the daemon waits on the
 * Keychain, or the read fails or is denied, a hosted provider looks keyless and its models
 * drop out of the list, so a user who set up long ago would be sent to the welcome steps.
 */
export function useSetupAtStart(): void {
  const connected = useConnection().state.status === "connected";
  const listing = useModelList(connected).data;
  const gate = useSetupStart();
  const actions = usePageActions();
  const navigate = useNavigate();
  const onWelcome = useRoute().name === "welcome";
  const sessions = useSessionList();

  useEffect(() => {
    if (!connected || listing === undefined || gate.decided()) return;
    gate.decide();
    // A chosen default or a session before this one: not a new user, whatever the list says.
    if (listing.default !== null || sessions.length > 0) return;
    const start = setupAtStart(true, listing);
    if (start?.kind === "auto") {
      // No default and one model ready: it is the default, as in the terminal, and nothing opens.
      const model = start.model;
      actions.setDefault(pickerName(model)).then(
        () => {
          startNoticeStore.set(`Using ${model.ref}, the only model ready. /setup to change.`);
        },
        () => undefined,
      );
      return;
    }
    if (start?.kind !== "window" || start.window.view !== "panel") return;
    // Already on the page, at whatever step the address names: stay.
    if (onWelcome) return;
    // Replace, so Back from the page does not return to a home that sends it here again.
    navigate(welcomePath(start.window.mode === "guided" ? "engine" : "model"), { replace: true });
  }, [connected, listing, gate, actions, navigate, onWelcome, sessions]);
}

/** Mounts the start rule once for the shell. It draws nothing. */
export function SetupAtStart(): null {
  useSetupAtStart();
  return null;
}
