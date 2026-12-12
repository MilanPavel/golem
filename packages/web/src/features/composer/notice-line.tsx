import { CopyCommand } from "../../ui/copy-command.tsx";

/** A button on the line. Without `onClick` it sends the message in the composer as it is. */
export type NoticeAction = { label: string; onClick?: () => void };

/** One line under the composer: what a command did, or where to find what the page lacks. */
export type CommandNotice = {
  text: string;
  /** A command to run in a terminal, shown in mono with a copy icon. */
  command?: string;
  /** Things the person may do about it, as small buttons after the text. */
  actions?: readonly NoticeAction[];
};

/** The notice as a status line, muted. `onSend` is what an action with no `onClick` does. */
export function NoticeLine({ notice, onSend }: { notice: CommandNotice; onSend?: () => void }) {
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-muted">
      <span>{notice.text}</span>
      {notice.command === undefined ? null : <CopyCommand command={notice.command} />}
      {(notice.actions ?? []).map((action) => (
        <button
          key={action.label}
          type="button"
          onClick={action.onClick ?? onSend}
          className="rounded-sm text-clay-ink underline outline-offset-2 outline-clay focus-visible:outline-2"
        >
          {action.label}
        </button>
      ))}
    </p>
  );
}
