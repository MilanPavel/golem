import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { HeroCard } from "./info-parts.tsx";
import { INSTALL_FACTS } from "./sample.ts";

const base = { fallbackVersion: "0.26.0", checkedAt: Date.now(), checking: false, busy: false, onRunAgain: () => undefined, onCheckAgain: () => undefined };

test("outside the app: one version, no app line", () => {
  render(<HeroCard {...base} install={INSTALL_FACTS.install} dataFolder="/Users/ann/.golem" />);
  expect(screen.getByText("v0.13.1")).toBeTruthy();
  expect(screen.queryByText(/app 0/)).toBeNull();
  expect(screen.getByText(/golem command installed/)).toBeTruthy();
});

test("in the app with another version: both show, with the computer", () => {
  render(
    <HeroCard
      {...base}
      install={INSTALL_FACTS.install}
      dataFolder="/Users/ann/.golem"
      app={{ version: "0.26.0", computer: "macOS 15.1 · Apple M2" }}
    />,
  );
  expect(screen.getByText("app 0.26.0 · golem 0.13.1")).toBeTruthy();
  expect(screen.getByText(/macOS 15.1 · Apple M2/)).toBeTruthy();
});

test("Copy details puts the plain text on the clipboard", async () => {
  const user = userEvent.setup();
  const spy = vi.spyOn(navigator.clipboard, "writeText");
  render(<HeroCard {...base} install={INSTALL_FACTS.install} dataFolder="/Users/ann/.golem" />);
  await user.click(screen.getByRole("button", { name: "Copy details" }));
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("Data folder: /Users/ann/.golem"));
  expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
});
