import { useRef } from "react";
import { cn } from "../../ui/cn.ts";
import { ChevronDownIcon, ChevronRightIcon, CloseIcon, FilterIcon, FolderPlusIcon } from "../../ui/icons.tsx";
import { Menu, MenuContent, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "../../ui/menu.tsx";
import { ProviderIcon } from "../../ui/provider-icons.tsx";
import type { SourceFilter } from "./claude-session.ts";
import {
  ACTIVITIES,
  GROUP_BYS,
  RECENTS_COUNTS,
  SORT_BYS,
  STATUSES,
  resetSessionsPref,
  setSessionsActivity,
  setSessionsGroupBy,
  setSessionsRecents,
  setSessionsSortBy,
  setSessionsSource,
  setSessionsStatus,
  type ActivityFilter,
  type GroupBy,
  type RecentsCount,
  type SessionsPrefs,
  type SortBy,
  type StatusFilter,
} from "./sessions-prefs.ts";
import { startGroupDraft } from "./group-state.ts";
import { activeChips } from "./sessions-list.ts";

export const SOURCE_WORDS: Record<SourceFilter, string> = { all: "Everywhere", golem: "golem", "claude-code": "Claude Code" };
export const ACTIVITY_WORDS: Record<ActivityFilter, string> = { "1d": "1d", "3d": "3d", "7d": "7d", "30d": "30d", all: "All" };
export const STATUS_WORDS: Record<StatusFilter, string> = { all: "All", working: "Working", waiting: "Waiting for you" };
export const GROUP_WORDS: Record<GroupBy, string> = { none: "None", time: "Time", folder: "Folder" };
export const SORT_WORDS: Record<SortBy, string> = { activity: "Last activity", name: "Name" };
const RECENTS_WORDS: Record<RecentsCount, string> = { "5": "5", "8": "8", "10": "10", "20": "20", all: "All" };

/** A row of the filter menu that opens a submenu of radio choices; it shows the choice that holds. */
export function FilterSub<T extends string>({
  label,
  value,
  words,
  values,
  onChange,
}: {
  label: string;
  value: T;
  words: Record<T, string>;
  values: readonly T[];
  onChange: (value: T) => void;
}) {
  return (
    <MenuSub>
      <MenuSubTrigger>
        <span className="flex-1">{label}</span>
        <span className="text-faint">{words[value]}</span>
        <ChevronRightIcon className="size-3 text-faint" aria-hidden="true" />
      </MenuSubTrigger>
      <MenuSubContent>
        <MenuRadioGroup value={value} onValueChange={(next) => onChange(next as T)} aria-label={label}>
          {values.map((item) => (
            <MenuRadioItem key={item} value={item}>
              {item === "claude-code" ? (
                <span className="flex items-center gap-1.5">
                  <ProviderIcon provider="claude" width={14} height={14} className="text-claude" />
                  {words[item]}
                </span>
              ) : (
                words[item]
              )}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSubContent>
    </MenuSub>
  );
}

export const SOURCES: readonly SourceFilter[] = ["golem", "claude-code", "all"];

/** Inside the filter field: one menu for the source, the time, the status, the groups and the order. A dot shows when a choice is not the default. */
export function FilterMenuButton({ prefs, anyClaude, changed, canGroup = false }: { prefs: SessionsPrefs; anyClaude: boolean; changed: boolean; canGroup?: boolean }) {
  // New group puts focus in its name field, so the menu does not take it back.
  const chose = useRef(false);
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label="Filter options"
          title="Filter options"
          className={cn(
            "absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-0.5 rounded-sm px-1.5 py-1 text-muted outline-offset-2 outline-clay hover:bg-line hover:text-ink focus-visible:outline-2 data-[state=open]:bg-line",
            changed && "text-ink",
          )}
        >
          <FilterIcon className="size-3.5" />
          <ChevronDownIcon className="size-3" />
          {changed ? <span aria-hidden="true" data-testid="filter-dot" className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-clay" /> : null}
        </button>
      </MenuTrigger>
      <MenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (chose.current) {
            chose.current = false;
            event.preventDefault();
            startGroupDraft();
          }
        }}
      >
        {anyClaude ? <FilterSub label="Source" value={prefs.source} words={SOURCE_WORDS} values={SOURCES} onChange={setSessionsSource} /> : null}
        <FilterSub label="Last activity" value={prefs.activity} words={ACTIVITY_WORDS} values={ACTIVITIES} onChange={setSessionsActivity} />
        <FilterSub label="Status" value={prefs.status} words={STATUS_WORDS} values={STATUSES} onChange={setSessionsStatus} />
        <MenuSeparator />
        <FilterSub label="Group by" value={prefs.groupBy} words={GROUP_WORDS} values={GROUP_BYS} onChange={setSessionsGroupBy} />
        <FilterSub label="Sort by" value={prefs.sortBy} words={SORT_WORDS} values={SORT_BYS} onChange={setSessionsSortBy} />
        <FilterSub label="Show in Recents" value={prefs.recents} words={RECENTS_WORDS} values={RECENTS_COUNTS} onChange={setSessionsRecents} />
        {canGroup ? (
          <>
            <MenuSeparator />
            <MenuItem
              onSelect={() => {
                chose.current = true;
              }}
            >
              <FolderPlusIcon className="size-3.5 text-muted" aria-hidden="true" />
              New group
            </MenuItem>
          </>
        ) : null}
      </MenuContent>
    </Menu>
  );
}

/** Small chips under the field, one for each choice that is not its default; × puts it back. */
export function FilterChips({ prefs, anyClaude, omit = [] }: { prefs: SessionsPrefs; anyClaude: boolean; omit?: readonly (keyof SessionsPrefs)[] }) {
  const chips = activeChips(prefs, anyClaude).filter((chip) => !omit.includes(chip.key));
  if (chips.length === 0) return null;
  return (
    <ul aria-label="Active filters" className="flex flex-wrap gap-1">
      {chips.map((chip) => (
        <li key={chip.key} className="flex items-center gap-0.5 rounded-full bg-line py-px pr-0.5 pl-2 text-row-meta text-muted">
          {chip.label}
          <button
            type="button"
            aria-label={`Clear ${chip.label}`}
            onClick={() => resetSessionsPref(chip.key)}
            className="grid size-4 place-items-center rounded-full outline-offset-1 outline-clay hover:bg-line-strong hover:text-ink focus-visible:outline-2"
          >
            <CloseIcon className="size-2.5" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}


type Choice<T extends string> = { label: string; value: T; words: Record<T, string>; values: readonly T[]; onChange: (value: T) => void };

/** One choice of the page's row of menus: its name and the choice that holds, then the radios. */
function ChoiceMenu<T extends string>({ label, value, words, values, onChange }: Choice<T>) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${words[value]}`}
          className="flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-sm text-muted outline-offset-2 outline-clay hover:bg-line hover:text-ink focus-visible:outline-2 data-[state=open]:bg-line"
        >
          {label}
          <span className="font-medium text-ink">{words[value]}</span>
          <ChevronDownIcon className="size-3 text-faint" aria-hidden="true" />
        </button>
      </MenuTrigger>
      <MenuContent>
        <MenuRadioGroup value={value} onValueChange={(next) => onChange(next as T)} aria-label={label}>
          {values.map((item) => (
            <MenuRadioItem key={item} value={item}>
              {words[item]}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

/** The page's choices as a row of menus: the same stored choices as the panel's menu, without Show in Recents. */
export function FilterMenuRow({ prefs, anyClaude }: { prefs: SessionsPrefs; anyClaude: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {anyClaude ? <ChoiceMenu label="Source" value={prefs.source} words={SOURCE_WORDS} values={SOURCES} onChange={setSessionsSource} /> : null}
      <ChoiceMenu label="Last activity" value={prefs.activity} words={ACTIVITY_WORDS} values={ACTIVITIES} onChange={setSessionsActivity} />
      <ChoiceMenu label="Status" value={prefs.status} words={STATUS_WORDS} values={STATUSES} onChange={setSessionsStatus} />
      <ChoiceMenu label="Group by" value={prefs.groupBy} words={GROUP_WORDS} values={GROUP_BYS} onChange={setSessionsGroupBy} />
      <ChoiceMenu label="Sort by" value={prefs.sortBy} words={SORT_WORDS} values={SORT_BYS} onChange={setSessionsSortBy} />
    </div>
  );
}
