import type { ReactNode } from "react";
import { Code } from "../../ui/code.tsx";
import { ChevronRightIcon, DataIcon, ImageIcon, PlusIcon, SettingsSkillsIcon } from "../../ui/icons.tsx";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "../../ui/menu.tsx";
import { modShortcut } from "../../ui/platform.ts";

/** One skill or data source in a submenu: its name and a few words about it. */
export type PlusRow = { name: string; note: string };

/** A submenu of the menu: up to five rows, then a link to the page that holds them all. */
export type PlusList = {
  rows: readonly PlusRow[];
  /** The list is still being fetched. */
  loading?: boolean;
  more: { label: string; onSelect: () => void };
};

/** What a place gives the + menu beyond the picker. A list a place does not have is left out of the menu. */
export type PlusMenuData = {
  skills?: PlusList;
  sources?: PlusList;
  /** The menu opened or closed: the lists are fetched only once it has been opened. */
  onOpenChange?: (open: boolean) => void;
};

const MAX_ROWS = 5;

function Row({ icon, children, hint }: { icon: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <>
      <span aria-hidden="true" className="grid size-4 flex-none place-items-center text-muted">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint}
    </>
  );
}

function Submenu({ label, icon, list, tag, empty, onPick, shown }: { label: string; icon: ReactNode; list: PlusList; tag: string; empty: string; onPick: (name: string) => void; shown: boolean }) {
  const rows = list.rows.slice(0, MAX_ROWS);
  return (
    <MenuSub {...(shown ? { open: true } : {})}>
      <MenuSubTrigger className="gap-2.5">
        <Row icon={icon} hint={<ChevronRightIcon className="size-4 flex-none text-faint" />}>
          {label}
        </Row>
      </MenuSubTrigger>
      <MenuSubContent className="w-72">
        {rows.length === 0 ? (
          <p className="px-2 py-1.5 text-muted">{list.loading === true ? "Loading…" : empty}</p>
        ) : (
          rows.map((row) => (
            <MenuItem key={row.name} className="gap-3" onSelect={() => onPick(row.name)}>
              <Code tone="inherit" className="min-w-0 flex-none truncate text-clay">
                {tag}
                {row.name}
              </Code>
              <span className="min-w-0 flex-1 truncate text-right text-meta text-faint">{row.note}</span>
            </MenuItem>
          ))
        )}
        <MenuSeparator />
        <MenuItem className="gap-3" onSelect={list.more.onSelect}>
          {list.more.label}
        </MenuItem>
      </MenuSubContent>
    </MenuSub>
  );
}

/**
 * The + of the message box: a menu of what can go into one message. The first row opens the picker;
 * the others write into the box. After any close, `onClosed` gives the focus back to the box.
 */
export function PlusMenu({
  disabled,
  data,
  onPicker,
  onPickSkill,
  onPickSource,
  onCommands,
  onClosed,
  demo,
}: {
  disabled: boolean;
  data?: PlusMenuData;
  onPicker: () => void;
  onPickSkill: (name: string) => void;
  onPickSource: (name: string) => void;
  /** Writes `/` into the box. Without it (a box with no commands) the row is left out. */
  onCommands?: () => void;
  onClosed: () => void;
  /** The gallery draws the menu open, and a submenu with it, without the page going inert. */
  demo?: { sub?: "skills" | "sources" };
}) {
  const more = data?.skills !== undefined || data?.sources !== undefined || onCommands !== undefined;
  return (
    <Menu {...(demo === undefined ? { onOpenChange: data?.onOpenChange } : { open: true, modal: false })}>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label="Add to your message"
          title="Add to your message"
          disabled={disabled}
          className="ml-1 grid size-8 flex-none place-items-center rounded-lg text-muted outline-offset-2 outline-clay hover:bg-sunken hover:text-ink focus-visible:outline-2 disabled:pointer-events-none data-[state=open]:bg-sunken data-[state=open]:text-ink"
        >
          <PlusIcon className="size-4" />
        </button>
      </MenuTrigger>
      <MenuContent
        side="top"
        align="start"
        className="w-64"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <MenuItem className="gap-2.5" onSelect={onPicker}>
          <Row icon={<ImageIcon className="size-4" />} hint={<span className="flex-none text-meta text-faint">{modShortcut("U")}</span>}>
            Add pictures or files
          </Row>
        </MenuItem>
        {more ? <MenuSeparator /> : null}
        {data?.skills === undefined ? null : (
          <Submenu label="Skills" icon={<SettingsSkillsIcon className="size-4" />} list={data.skills} tag="/" empty="No skills yet" onPick={onPickSkill} shown={demo?.sub === "skills"} />
        )}
        {data?.sources === undefined ? null : (
          <Submenu label="Sources" icon={<DataIcon className="size-4" />} list={data.sources} tag="@" empty="No sources yet" onPick={onPickSource} shown={demo?.sub === "sources"} />
        )}
        {onCommands === undefined ? null : (
          <MenuItem className="gap-2.5" onSelect={onCommands}>
            <Row icon={<Code tone="inherit">/</Code>} hint={<Code tone="inherit" className="flex-none text-faint">/</Code>}>
              Commands…
            </Row>
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}
