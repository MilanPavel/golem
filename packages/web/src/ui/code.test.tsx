import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Code } from "./code.tsx";

test("Code renders a <code>", () => {
  render(<Code>golem install</Code>);
  const node = screen.getByText("golem install");
  expect(node.tagName).toBe("CODE");
});
