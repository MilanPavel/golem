import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ClaudeDockView, COPY_SOON } from "./claude-dock.tsx";

const claude = (live: "working" | "waiting" | "idle" | "ended") => ({
  tool: "claude-code" as const,
  source_id: "s",
  transcript_path: "/x.jsonl",
  live,
  read_only: true,
});
const FACTS = { model: "claude-sonnet-5-5", folder: "golem", context: "84.2K / 200K", mode: "Ask before edits" };

test("a live session shows its state, the facts, and no composer", () => {
  render(<ClaudeDockView claude={claude("working")} {...FACTS} />);
  expect(screen.getByText("working")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Open in a terminal" })).toBeTruthy();
  for (const fact of Object.values(FACTS)) expect(screen.getAllByText(fact).length).toBeGreaterThan(0);
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("a waiting session says it waits for you", () => {
  render(<ClaudeDockView claude={claude("waiting")} {...FACTS} />);
  expect(screen.getByText("waiting for you")).toBeTruthy();
});

test("Copy to a golem chat is off, and a tooltip says why", async () => {
  const user = userEvent.setup();
  render(<ClaudeDockView claude={claude("idle")} {...FACTS} />);
  const button = screen.getByRole("button", { name: "Copy to a golem chat" });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  await user.hover(button.parentElement!);
  expect((await screen.findAllByText(COPY_SOON)).length).toBeGreaterThan(0);
});

test("Copy to a golem chat runs its action when there is one", async () => {
  const onCopy = vi.fn();
  render(<ClaudeDockView claude={claude("ended")} {...FACTS} onCopy={onCopy} />);
  expect(screen.getByText("ended")).toBeTruthy();
  await userEvent.setup().click(screen.getByRole("button", { name: "Copy to a golem chat" }));
  expect(onCopy).toHaveBeenCalledOnce();
});
