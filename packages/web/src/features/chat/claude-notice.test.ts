import { describe, expect, it } from "vitest";
import { parseUserText } from "./claude-notice.ts";

describe("parseUserText", () => {
  it("leaves plain text alone", () => {
    expect(parseUserText("a < b")).toEqual({ notices: [], text: "a < b" });
  });

  it("turns a task notification into a notice", () => {
    const raw = `<task-notification>
<task-id>b45o3w29e</task-id>
<output-file>/tmp/x.output</output-file>
<status>completed</status>
<summary>Background command "Rerun" completed (exit code 0)</summary>
</task-notification>`;
    expect(parseUserText(raw)).toEqual({
      notices: [{ kind: "task", status: "completed", summary: 'Background command "Rerun" completed (exit code 0)' }],
      text: "",
    });
  });

  it("keeps text written after the notification", () => {
    const raw = "<task-notification><status>failed</status><summary>Build</summary></task-notification>\nwhy did it fail?";
    expect(parseUserText(raw).text).toBe("why did it fail?");
  });

  it("turns a slash command into a notice", () => {
    const raw = "<command-name>/rename</command-name>\n<command-message>rename</command-message>\n<command-args>ui polish</command-args>";
    expect(parseUserText(raw)).toEqual({ notices: [{ kind: "command", command: "/rename ui polish" }], text: "" });
  });
});
