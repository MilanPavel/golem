import { render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PROVIDERS } from "../settings/models/derive.ts";
import { ProviderSetup } from "../settings/models/provider-setup.tsx";
import { EngineStep } from "../welcome/engine-step.tsx";
import { engineProps } from "../welcome/sample.ts";
import { askAppForKey, canAddKey } from "./add-key.tsx";

const bridge = (value: unknown): void => {
  (globalThis as { __GOLEM_APP__?: unknown }).__GOLEM_APP__ = value;
};
afterEach(() => {
  bridge(undefined);
});

const keyStep = (change = {}) => <EngineStep {...engineProps({ choice: "key", ...change })} />;
const anthropic = PROVIDERS.find((item) => item.id === "anthropic");
if (anthropic === undefined) throw new Error("anthropic is a provider");

test("the app says whether it can add a key", () => {
  expect(canAddKey(undefined)).toBe(false);
  expect(canAddKey({ version: "0.27.1" })).toBe(false);
  expect(canAddKey({ version: "0.27.1", addKey: true })).toBe(true);
});

test("the request carries the provider name only, and only a plain one", () => {
  const go = vi.fn();
  askAppForKey("anthropic", go);
  expect(go).toHaveBeenCalledWith("golem-app://add-key?provider=anthropic");
  askAppForKey("a b&x=1", go);
  askAppForKey("", go);
  expect(go).toHaveBeenCalledTimes(1);
});

test("inside the app the key card has Add key… and no terminal line", () => {
  bridge({ version: "0.27.1", addKey: true });
  render(keyStep());
  expect(screen.getByRole("button", { name: "Add key…" })).toBeTruthy();
  expect(screen.queryByText(/Run this in a terminal/)).toBeNull();
  expect(screen.queryByText(/golem auth set/)).toBeNull();
});

test("outside the app the terminal line stays", () => {
  render(keyStep());
  expect(screen.queryByRole("button", { name: "Add key…" })).toBeNull();
  expect(screen.getByText(/Run this in a terminal/)).toBeTruthy();
  expect(screen.getByText("golem auth set anthropic")).toBeTruthy();
  expect(screen.queryByText(/No golem command/)).toBeNull();
});

test("outside the app, with no golem on the PATH, the line says where to get it", () => {
  render(keyStep({ golemOnPath: false }));
  expect(screen.getByText(/In the app, use Install the golem command in the menu bar menu/)).toBeTruthy();
});

test("Add key… in Settings › Models, and the terminal line outside the app", () => {
  bridge({ version: "0.27.1", addKey: true });
  const view = render(<ProviderSetup provider={anthropic} envVar="ANTHROPIC_API_KEY" />);
  expect(screen.getByRole("button", { name: "Add key…" })).toBeTruthy();
  expect(screen.queryByText("golem auth set anthropic")).toBeNull();
  view.unmount();
  bridge(undefined);
  render(<ProviderSetup provider={anthropic} envVar="ANTHROPIC_API_KEY" golemOnPath={false} />);
  expect(screen.getByText("golem auth set anthropic")).toBeTruthy();
  expect(screen.getByText(/No golem command\?/)).toBeTruthy();
});
