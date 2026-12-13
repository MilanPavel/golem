import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { DIALOG_RULES, expectAxeClean, showTheme } from "./gallery-test-utils.ts";

/**
 * Every section of one theme's panel, by the id its heading gives it. `gallery.test.tsx` fails when the
 * gallery has a section that is not in this list, so a new section cannot skip axe.
 */
export const GALLERY_SECTIONS = [
  "trace",
  "button",
  "icon-button",
  "copy",
  "connection-screens",
  "sessions-panel",
  "sessions-list-rows",
  "sessions-filter",
  "all-sessions",
  "sessions-groups",
  "helpers-in-the-list",
  "helper-card",
  "routines",
  "workflows",
  "data",
  "data-icons",
  "data-result",
  "data-saved-queries",
  "data-table-view",
  "pictures",
  "pasted-text",
  "type-scale",
  "dictation",
  "runs",
  "workflow-run",
  "rail",
  "sessions-flyout",
  "inbox-panel",
  "folder-browser",
  "folder-menu",
  "setup-form",
  "mcp-servers",
  "skills",
  "agents",
  "measure",
  "measure-data",
  "agent-limits",
  "use-helpers",
  "claude-code-settings",
  "memory",
  "chat-stage",
  "settings-chat",
  "settings-appearance",
  "mode-track",
  "settings-models",
  "routing",
  "settings-context",
  "usage",
  "tools-panel",
  "mcp-sign-in",
  "mcp-token",
  "welcome-page",
  "download-row",
  "session-title-rename-and-close",
  "empty-screen",
  "dock",
  "message-box",
  "composer-row",
  "plus-menu",
  "dock-slash-commands",
  "approval",
  "input-textarea",
  "card",
  "badge",
  "kbd",
  "status-dot",
  "pixel-golem",
  "tab-icon-and-title",
  "transcript",
  "code-in-your-message",
  "turn",
  "type",
  "thinking",
  "cost",
  "routed-answers",
  "cut-reply",
  "writing-a-file",
  "plan-card",
  "diff",
  "todo-list",
  "workbench",
  "batch-card",
  "branch-chip-and-menu",
  "steps-tab",
  "runs-helpers",
  "helper-panel",
  "helper-banner-receipt",
  "changes-tab",
  "files-tab",
  "changes-by-turn",
  "checks-strip",
  "checks-tab",
  "checks-question",
  "commit-dialog",
  "undo-dialogs",
  "command-palette-and-keys",
  "model-dialog",
  "model-list",
  "dialog-popover-menu-tooltip",
] as const;

/**
 * One axe test per section. Each test renders the gallery shell with only its own section (`only`), so the
 * time and the jsdom memory of a test follow the section, not the 78 of them. The theme attribute, the
 * providers and the `main` landmark are the same as on the page.
 */
export function sectionAxeTests(theme: "slip" | "kiln", ids: readonly (typeof GALLERY_SECTIONS)[number][] = GALLERY_SECTIONS): void {
  for (const id of ids) {
    test(`the gallery's ${id} section in ${theme} passes axe`, async () => {
      showTheme(theme);
      const { container } = render(<Gallery only={id} />);
      const section = container.querySelector(`[data-theme="${theme}"] section[id="${id}"]`);
      expect(section, id).toBeTruthy();
      // The trace demos repeat the same "Context window" landmark, and the welcome cases the same "Keep golem
      // one click away" one, and the two import demos the same app names, and the three Finished helpers demos the same block, and the workflow states that follow a finished run the same "Result of the run", so unique landmark names are not checked in those.
      const rules = id === "trace" || id === "dock" || id === "routing" || id === "settings-context" || id === "workbench" || id === "helper-panel" || id === "helper-banner-receipt" || id === "welcome-page" || id === "mcp-servers" || id === "agents" || id === "measure" || id === "measure-data" || id === "agent-limits" || id === "use-helpers" || id === "workflows" ? { ...DIALOG_RULES, "landmark-unique": { enabled: false } } : DIALOG_RULES;
      await expectAxeClean(section as Element, rules);
    });
  }
}
