import { expect, test } from "vitest";
import { INSTALL_FACTS } from "./sample.ts";
import { appDiffers, commandState, detailsText, readDesktopFacts } from "./about-details.ts";

const install = INSTALL_FACTS.install;
if (install == null) throw new Error("the sample has install facts");

test("the bridge is read only when it has a version", () => {
  expect(readDesktopFacts(undefined)).toBeNull();
  expect(readDesktopFacts({ computer: "x" })).toBeNull();
  expect(readDesktopFacts({ version: "v0.26.0", computer: "macOS 15.1 · Apple M2" })).toEqual({ version: "0.26.0", computer: "macOS 15.1 · Apple M2" });
  expect(readDesktopFacts({ version: "0.26.0", computer: "" })).toEqual({ version: "0.26.0", computer: null });
});

test("the app version shows only when it differs", () => {
  expect(appDiffers({ version: "0.26.0", computer: null }, "0.26.0")).toBe(false);
  expect(appDiffers({ version: "0.26.0", computer: null }, "0.25.0")).toBe(true);
  expect(appDiffers(null, "0.25.0")).toBe(false);
});

test("the golem command follows the binary on the PATH", () => {
  expect(commandState(undefined)).toBeNull();
  expect(commandState({ ...install, binary: null })).toBe("not installed");
  expect(commandState(install)).toBe("installed");
});

test("the copied text, in the app and out of it", () => {
  const app = { version: "0.26.0", computer: "macOS 15.1 · Apple M2" };
  expect(detailsText({ version: "0.25.0", install, app, dataFolder: "/Users/ann/.golem" })).toBe(
    [
      "app 0.26.0 · golem 0.25.0",
      "Installed as: homebrew",
      "Data folder: /Users/ann/.golem",
      "Computer: macOS 15.1 · Apple M2",
      "golem command: installed (/opt/homebrew/bin/golem)",
    ].join("\n"),
  );
  expect(detailsText({ version: "0.26.0", install: { ...install, binary: null }, app: null, dataFolder: null })).toBe(
    ["golem 0.26.0", "Installed as: homebrew", "golem command: not installed"].join("\n"),
  );
});
