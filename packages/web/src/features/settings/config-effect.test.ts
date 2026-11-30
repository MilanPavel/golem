import { expect, test } from "vitest";
import { effectsOfChange } from "./config-effect.ts";

const BEFORE = 'default_model = "a"\n\n# note\n[mcp.git]\ncommand = "uvx"\n\n[[rule]]\ntool = "bash"\n';

test("a change says when it takes effect, grouped, and comments do not count", () => {
  const after = 'default_model = "b"\n\n# other note\n[mcp.git]\ncommand = "uvx"\n\n[[rule]]\ntool = "bash"\n\n[[rule]]\ntool = "edit"\n';
  expect(effectsOfChange(BEFORE, after, [])).toEqual([
    { when: "at the next model call", names: ["default_model"] },
    { when: "at the next tool call", names: ["[[rule]]"] },
  ]);
});

test("a part the daemon says needs a restart, or one the table does not know, is not claimed", () => {
  expect(effectsOfChange(BEFORE, `log_level = "debug"\n${BEFORE}\n[ollama]\nhost = "x"\n`, ["log_level", "ollama"])).toEqual([]);
});

test("a removed part counts as changed", () => {
  expect(effectsOfChange(BEFORE, 'default_model = "a"\n', [])).toEqual([
    { when: "when the file changes: golem starts, stops or restarts the servers that changed", names: ["[mcp]"] },
    { when: "at the next tool call", names: ["[[rule]]"] },
  ]);
});
