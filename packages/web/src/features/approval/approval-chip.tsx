import { displayToolName, type ToolBlock } from "@golem/view";
import { cn } from "../../ui/cn.ts";
import { chipText, verdictText } from "./text.ts";

/** How a question about a tool call ended, as a small chip under its row: `✓ get_me · this chat`. */
export function ApprovalChip({ tool }: { tool: ToolBlock }) {
  const approval = tool.approval;
  if (approval === undefined) return null;
  const answer = approval.answer;
  const elsewhere = answer?.elsewhere === true;
  const denied = answer?.decision === "deny" && !elsewhere;
  return (
    <span
      data-approval-chip={elsewhere ? "elsewhere" : (answer?.decision ?? "none")}
      title={answer === undefined ? "Not answered" : verdictText(answer)}
      className={cn(
        "mt-0.5 mb-1 ml-4 inline-flex w-fit max-w-full items-center gap-1 rounded-sm px-1.5 py-0.5 text-meta",
        answer === undefined || elsewhere ? "bg-sunken text-muted" : denied ? "bg-deny-soft text-deny" : "bg-allow-soft text-allow",
      )}
    >
      <span aria-hidden="true">{answer === undefined || elsewhere ? "–" : denied ? "✗" : "✓"}</span>
      <span className="truncate">
        {displayToolName(tool.name)} · {chipText(answer)}
      </span>
    </span>
  );
}
