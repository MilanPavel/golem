import { Box, Text } from "ink";

import { type ApprovalLine, approvalLines } from "./approval.ts";
import { type ArgsEdit, argsEditLines } from "./approval-edit.ts";
import type { PendingApproval } from "@golem/view";
import { DIFF_ADD, DIFF_DEL, DIFF_HUNK } from "./theme.ts";

/** The waiting tool call above the composer, with its diff when it changes a file. */
export function ApprovalBand({
  approval,
  edit,
  columns,
  height,
  offset,
  pager = null,
  claude = false,
  unsandboxed = false,
}: {
  approval: PendingApproval;
  /** The call's arguments open in the editor, which replaces the diff. */
  edit: ArgsEdit | null;
  columns: number;
  height: number;
  offset: number;
  /** `1 of 2 · tab next` when several questions wait. */
  pager?: string | null;
  /** The question is a Claude Code session's: its rules ask, and there is no "allow in this chat". */
  claude?: boolean;
  /** The daemon has no sandbox for shell commands, so each one asks. */
  unsandboxed?: boolean;
}) {
  return (
    <Box flexDirection="column" width={columns} height={height} flexShrink={0} overflow="hidden">
      {(edit === null ? approvalLines(approval, columns, height, offset, pager, claude, unsandboxed) : argsEditLines(approval, edit, columns))
        .slice(0, height)
        .map((line, index) => (
          <Text
            key={index}
            bold={line.bold === true}
            dimColor={line.dim === true || line.tone === "meta"}
            color={colorOf(line)}
            wrap="truncate-end"
          >
            {line.text}
          </Text>
        ))}
    </Box>
  );
}

function colorOf(line: ApprovalLine): string | undefined {
  switch (line.tone) {
    case "question":
      return "yellow";
    case "add":
      return DIFF_ADD;
    case "del":
      return DIFF_DEL;
    case "hunk":
      return DIFF_HUNK;
    default:
      return undefined;
  }
}
