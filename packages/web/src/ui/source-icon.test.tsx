import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { SourceIcon } from "./source-icon.tsx";

test("the Claude Code source draws Claude's mark in clay, hidden from screen readers", () => {
  const { container } = render(<SourceIcon source="claude-code" />);
  const svg = container.querySelector("svg");
  expect(svg?.querySelector("path")).not.toBeNull();
  expect(svg?.getAttribute("aria-hidden")).toBe("true");
  expect(svg?.getAttribute("class")).toContain("text-claude");
});

test("working shows a pulsing clay corner, waiting a wait corner, others none", () => {
  const corner = (state?: "working" | "waiting" | "idle" | "ended") => {
    const { container, unmount } = render(<SourceIcon source="claude-code" state={state} />);
    const badge = container.querySelector('span[aria-hidden="true"]');
    const className = badge?.getAttribute("class") ?? null;
    unmount();
    return className;
  };
  expect(corner("working")).toContain("bg-clay");
  expect(corner("working")).toContain("animate-pulse");
  expect(corner("waiting")).toContain("bg-wait");
  expect(corner("waiting")).not.toContain("animate-pulse");
  expect(corner("idle")).toBeNull();
  expect(corner("ended")).toBeNull();
  expect(corner(undefined)).toBeNull();
});

test("the screen reader reads the source and its state", () => {
  const { unmount } = render(<SourceIcon source="claude-code" state="working" />);
  expect(screen.getByText("Claude Code, working")).toBeTruthy();
  unmount();
  render(<SourceIcon source="claude-code" />);
  expect(screen.getByText("Claude Code")).toBeTruthy();
});
