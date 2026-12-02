import assert from "node:assert/strict";
import { test } from "node:test";
import { shortModelName } from "./model-name.ts";

test("a model id reads as a short name", () => {
  assert.equal(shortModelName("anthropic/claude-haiku-5-5"), "Haiku 5.5");
  assert.equal(shortModelName("claude-sonnet-4-5"), "Sonnet 4.5");
  assert.equal(shortModelName("deepseek/chat"), "Chat");
  assert.equal(shortModelName("qwen3.5:9b"), "Qwen3.5 9b");
  assert.equal(shortModelName("openai/gpt-5-mini"), "GPT 5 Mini");
  assert.equal(shortModelName("claude"), "claude");
});
