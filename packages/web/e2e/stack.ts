import type { Locator, Page } from "@playwright/test";

import { expect } from "./fixtures.ts";
import { startFakeModel, type FakeModel } from "./fake-model.ts";
import { startFakeOmlx, type FakeOmlx, type FakeOmlxOptions } from "./fake-omlx.ts";
import { startFakeOllama, type FakeOllama, type FakeOllamaOptions } from "./fake-ollama.ts";
import {
  startDaemon,
  startGateway,
  startSecondClient,
  writeConfig,
  type Daemon,
  type Gateway,
  type Rig,
  type SecondClient,
} from "./harness.ts";

export interface Stack {
  model: FakeModel;
  home: string;
  daemon: Daemon;
  gateway: Gateway;
  second: SecondClient;
  ollama?: FakeOllama;
  omlx?: FakeOmlx;
}

export interface StackOptions {
  /** Start a stub of Ollama (see `FakeOllamaOptions`; `chatModel` makes an installed model the default chat model, in place of the fake one). The daemon reaches it and not the real registry. */
  ollama?: FakeOllamaOptions & { chatModel?: string };
  /** Start a stub of oMLX (`chatModel` makes one of its models the default chat model). The daemon only probes it, since `[omlx] start = "manual"`, so it never starts a real one. */
  omlx?: FakeOmlxOptions & { chatModel?: string };
  /** False leaves the fake model out of the config, as on a fresh install with no model chosen. Default true. */
  chat?: boolean;
}

/** Connections to the registry go to a closed port, and 127.0.0.1 skips the proxy. */
const NO_NETWORK = { HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost" };

/** A fake model, a daemon on a temp home, a gateway, and a second client on the daemon socket. */
export async function startStack(rig: Rig, options: StackOptions = {}): Promise<Stack> {
  const model = rig.own(await startFakeModel());
  const { chatModel, ...ollamaOptions } = options.ollama ?? {};
  const ollama = options.ollama === undefined ? undefined : rig.own(await startFakeOllama(ollamaOptions));
  const { chatModel: omlxChat, ...omlxOptions } = options.omlx ?? {};
  const omlx = options.omlx === undefined ? undefined : rig.own(await startFakeOmlx(omlxOptions));
  const home = rig.home();
  const lines = ["session_titles = false"];
  if (omlxChat !== undefined) {
    lines.push(`default_model = "omlx/${omlxChat}"`);
  } else if (chatModel !== undefined) {
    lines.push(`default_model = "ollama/${chatModel}"`);
  } else if (options.chat !== false) {
    lines.push(
      'model_provider = "openai_compat"',
      'model_name = "fake"',
      `model_base_url = "${model.baseUrl}"`,
    );
  }
  if (ollama !== undefined) {
    lines.push("", "[providers.ollama]", `base_url = "${ollama.baseUrl}"`, "", "[ollama]", "start = false");
  }
  if (omlx !== undefined) lines.push("", "[omlx]", `base_url = "${omlx.baseUrl}"`, `port = ${omlx.port}`, 'start = "manual"');
  writeConfig(home, lines);
  const quiet = ollama !== undefined || omlx !== undefined;
  // oMLX's own settings and models folder are looked for under OMLX_BASE_PATH: keep them off the real ~/.omlx.
  const env = { ...(quiet ? NO_NETWORK : {}), ...(omlx === undefined ? {} : { OMLX_BASE_PATH: `${home}/omlx`, HF_ENDPOINT: `http://127.0.0.1:${omlx.port}` }) };
  const daemon = rig.own(await startDaemon(home, { env }));
  const gateway = rig.own(await startGateway(home));
  const second = rig.own(await startSecondClient(home));
  return { model, home, daemon, gateway, second, ...(ollama === undefined ? {} : { ollama }), ...(omlx === undefined ? {} : { omlx }) };
}

export const composer = (page: Page): Locator => page.getByRole("textbox", { name: "Message" });
export const answers = (page: Page): Locator => page.getByRole("article", { name: "golem" });
export const youSaid = (page: Page): Locator => page.getByRole("article", { name: "You" });
/** The rail's golem, named `golem v<version> · connected` while the link is up. */
export const railConnected = (page: Page): Locator => page.getByRole("img", { name: /· connected/ });
export const sessionsPanel = (page: Page): Locator => page.getByRole("complementary", { name: "Sessions" });

export async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Opens the gateway link, sends the first message from the empty screen, and returns the session's path. */
export async function firstMessage(page: Page, url: string, text: string): Promise<string> {
  await page.goto(url);
  await expect(railConnected(page)).toBeVisible();
  await send(page, text);
  await page.waitForURL(/\/s\/[^/]+$/);
  return new URL(page.url()).pathname;
}

/** The session id in a page path such as `/s/abc`. */
export function sessionId(pathname: string): string {
  return pathname.replace(/^\/s\//, "");
}

export function setTheme(page: Page, theme: "slip" | "kiln"): Promise<void> {
  return page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
}
