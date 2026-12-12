import type { ChatMessage } from "@golem/view";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { UserMessage } from "./transcript.tsx";

const user = (text: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ id: "u", role: "user", text, streaming: false, ...over });
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

test("a fenced block is drawn with its label, Copy and the code, between the sentences", async () => {
  const code = "const a = 1;\nreturn a;";
  const { container } = render(<UserMessage message={user("Why?\n```ts\n" + code + "\n```\nThanks")} />);
  const block = container.querySelector("[data-code-block]") as HTMLElement;
  expect(block.textContent).toContain("ts");
  expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
  const inner = block.querySelector("pre > code") as HTMLElement;
  await waitFor(() => expect(inner.dataset["highlighted"]).toBe("true"), { timeout: 10_000 });
  expect(inner.textContent).toBe(code);
  const bubble = container.querySelector("article > div") as HTMLElement;
  expect(bubble.textContent).toContain("Why?");
  expect(bubble.textContent).toContain("Thanks");
  expect(bubble.textContent).not.toContain("```");
});

test("Copy puts the code on the clipboard, without the fences", async () => {
  let copied = "";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (t: string) => {
        copied = t;
        return Promise.resolve();
      },
    },
  });
  render(<UserMessage message={user("```py\nprint(1)\n```")} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
  await waitFor(() => expect(copied).toBe("print(1)"));
});

test("an unknown language is plain monospace, and inline code is a code element", () => {
  const { container } = render(<UserMessage message={user("run `ls -a` now\n```klingon\nqapla'\n```")} />);
  const code = container.querySelector("pre > code") as HTMLElement;
  expect(code.className).toBe("");
  expect(code.textContent).toBe("qapla'");
  const inline = [...container.querySelectorAll("code")].find((c) => c.textContent === "ls -a");
  expect(inline).toBeTruthy();
  expect(inline?.closest("pre")).toBeNull();
});

test("text that only looks like markdown stays plain: no element is made from it", () => {
  const text = "# title\n* item\n<b>x</b>\n[a](b)\n  spaced";
  const { container } = render(<UserMessage message={user(text)} />);
  const bubble = container.querySelector("article > div") as HTMLElement;
  expect(bubble.children).toHaveLength(0);
  expect(bubble.textContent).toBe(text);
  expect(bubble.innerHTML).toContain("&lt;b&gt;x&lt;/b&gt;");
});

test("an unclosed fence is plain text", () => {
  const text = "look\n```python\nprint(1)";
  const { container } = render(<UserMessage message={user(text)} />);
  expect(container.querySelector("[data-code-block]")).toBeNull();
  expect(container.querySelector("article > div")?.textContent).toBe(text);
});

test("a block of 12 lines is not folded", () => {
  render(<UserMessage message={user("```\n" + lines(12) + "\n```")} />);
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
});

test("a block of 13 lines folds to 12 and Show more opens it", () => {
  const { container } = render(<UserMessage message={user("```\n" + lines(13) + "\n```")} />);
  const code = () => container.querySelector("pre > code") as HTMLElement;
  expect(code().textContent).toBe(lines(12));
  const more = screen.getByRole("button", { name: "Show more" });
  expect(more.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(more);
  expect(code().textContent).toBe(lines(13));
  const less = screen.getByRole("button", { name: "Show less" });
  expect(less.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(less);
  expect(code().textContent).toBe(lines(12));
});

test("the skill chip and the notices still show", () => {
  render(
    <UserMessage
      message={user("<task-notification><status>done</status><summary>Built it</summary></task-notification>Go `now`", { skill: { name: "ship" } })}
    />,
  );
  expect(screen.getByText("ship")).toBeTruthy();
  expect(screen.getByText("Built it")).toBeTruthy();
  expect(screen.getByText("now")).toBeTruthy();
});
