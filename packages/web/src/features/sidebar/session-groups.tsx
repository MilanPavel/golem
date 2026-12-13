import { createContext, useContext, useId, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import type { SessionGroup } from "../../store/groups.ts";
import { cn } from "../../ui/cn.ts";
import { IconButton } from "../../ui/icon-button.tsx";
import { ChevronDownIcon, ChevronRightIcon, MoreIcon } from "../../ui/icons.tsx";
import { Menu, MenuContent, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "../../ui/menu.tsx";
import { useGroups, usePageActions } from "../../store/page-context.tsx";
import { groupErrorText } from "../../store/errors.ts";
import { endGroupDraft, openGroup, toggleGroupFold, useFoldedGroups, useGroupDraft } from "../sessions/group-state.ts";
import { RenameField } from "../sessions/rename-field.tsx";

/** What the panel can do with groups. Without it the panel shows no group controls. */
export type GroupActions = {
  create: (name: string) => Promise<SessionGroup>;
  rename: (groupId: string, name: string) => Promise<void>;
  remove: (groupId: string) => Promise<void>;
  /** A null `groupId` takes the session out of its group, back to Recents. */
  move: (sessionId: string, groupId: string | null) => Promise<void>;
};

type GroupsApi = { groups: readonly SessionGroup[]; actions: GroupActions };

/** The groups from the daemon and what the page can do with them; undefined for both on a daemon without groups. */
export function useLiveGroups(): { groups: readonly SessionGroup[] | undefined; actions: GroupActions | undefined } {
  const page = usePageActions();
  const { available, groups } = useGroups();
  const actions = useMemo<GroupActions>(
    () => ({
      create: (name) => page.createGroup(name),
      rename: (groupId, name) => page.renameGroup(groupId, name),
      remove: (groupId) => page.deleteGroup(groupId),
      move: (sessionId, groupId) => page.moveSession(sessionId, groupId),
    }),
    [page],
  );
  return available ? { groups, actions } : { groups: undefined, actions: undefined };
}

const GroupsContext = createContext<GroupsApi | null>(null);

/** The groups and what to do with them, for the rows below. */
export function GroupsProvider({ groups, actions, children }: { groups: readonly SessionGroup[] | undefined; actions: GroupActions | undefined; children: ReactNode }) {
  // Always in the tree, so the panel is not mounted again when the groups arrive.
  const value = useMemo(() => (groups === undefined || actions === undefined ? null : { groups, actions }), [groups, actions]);
  return <GroupsContext.Provider value={value}>{children}</GroupsContext.Provider>;
}

/** Null when the panel has no groups (an older daemon, or none given). */
export function useGroupsApi(): GroupsApi | null {
  return useContext(GroupsContext);
}

const DRAG_TYPE = "application/x-golem-session";

/** A session row's drag: its id travels in the drag, and the heads read it on drop. */
export function dragProps(sessionId: string): { draggable: true; onDragStart: (event: DragEvent) => void } {
  return {
    draggable: true,
    onDragStart(event) {
      event.dataTransfer.setData(DRAG_TYPE, sessionId);
      event.dataTransfer.effectAllowed = "move";
    },
  };
}

/** A head that takes a dropped row: `groupId` null is the Recents head. It shows that it will take it. */
export function useDropTarget(groupId: string | null) {
  const api = useGroupsApi();
  const [over, setOver] = useState(false);
  if (api === null) return { over: false, props: {} };
  const carries = (event: DragEvent) => event.dataTransfer.types.includes(DRAG_TYPE);
  return {
    over,
    props: {
      onDragOver(event: DragEvent) {
        if (!carries(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setOver(true);
      },
      onDragLeave() {
        setOver(false);
      },
      onDrop(event: DragEvent) {
        setOver(false);
        const sessionId = event.dataTransfer.getData(DRAG_TYPE);
        if (sessionId === "") return;
        event.preventDefault();
        if (groupId !== null) openGroup(groupId);
        void api.actions.move(sessionId, groupId).catch(() => undefined);
      },
    },
  };
}

/** The head's look while a row is over it. */
export const DROP_OVER = "bg-clay-soft ring-1 ring-clay ring-inset";

/** "Move to group" and "Remove from group" in a session row's menu. `onNewGroup` opens the name field once the menu has closed. */
export function MoveItems({ session, onNewGroup }: { session: { session_id: string; group_id?: string | null }; onNewGroup: () => void }) {
  const api = useGroupsApi();
  if (api === null) return null;
  const current = session.group_id ?? "";
  const known = api.groups.some((group) => group.id === current);
  const move = (groupId: string | null) => {
    if (groupId !== null) openGroup(groupId);
    void api.actions.move(session.session_id, groupId).catch(() => undefined);
  };
  return (
    <>
      <MenuSub>
        <MenuSubTrigger>
          <span className="flex-1">Move to group</span>
          <ChevronRightIcon className="size-3 text-faint" aria-hidden="true" />
        </MenuSubTrigger>
        <MenuSubContent>
          {api.groups.length === 0 ? null : (
            <MenuRadioGroup value={known ? current : ""} onValueChange={(id) => id !== "" && id !== current && move(id)} aria-label="Move to group">
              {api.groups.map((group) => (
                <MenuRadioItem key={group.id} value={group.id}>
                  {group.name}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          )}
          {api.groups.length === 0 ? null : <MenuSeparator />}
          <MenuItem
            onSelect={onNewGroup}
          >
            New group…
          </MenuItem>
        </MenuSubContent>
      </MenuSub>
      {known ? <MenuItem onSelect={() => move(null)}>Remove from group</MenuItem> : null}
    </>
  );
}

/** A group's head: its name (it folds the group), the count, and a menu with Rename and Delete group. */
export function GroupHead({ group, count, headId, bodyId }: { group: SessionGroup; count: number; headId: string; bodyId: string }) {
  const api = useGroupsApi();
  const folded = useFoldedGroups().has(group.id);
  const drop = useDropTarget(group.id);
  const [renaming, setRenaming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const chose = useRef(false);
  if (api === null) return null;
  return (
    <div
      data-group-head={group.id}
      data-drop={drop.over ? "" : undefined}
      {...drop.props}
      className={cn("group flex items-center gap-1 rounded-sm px-2.5 text-xs font-medium text-faint", drop.over && DROP_OVER)}
    >
      {renaming ? (
        <RenameField
          initial={group.name}
          label={`Rename group ${group.name}`}
          errorText={(error) => groupErrorText(error, "Could not rename the group.")}
          onSave={(name) => api.actions.rename(group.id, name)}
          onEnd={(how) => {
            setRenaming(false);
            if (how !== "blur") requestAnimationFrame(() => trigger.current?.focus());
          }}
        />
      ) : (
        <>
          <button
            type="button"
            id={headId}
            aria-expanded={!folded}
            aria-controls={bodyId}
            onClick={() => toggleGroupFold(group.id)}
            className="flex min-w-0 items-center gap-1 rounded-sm py-0.5 text-left outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2"
          >
            <span className="truncate">{group.name}</span>
            <ChevronDownIcon className={cn("size-3 shrink-0 transition-transform", folded && "-rotate-90")} aria-hidden="true" />
          </button>
          <span className="shrink-0 text-faint" aria-label={`${count} ${count === 1 ? "session" : "sessions"}`}>
            {count}
          </span>
          <span className="flex-1" />
          <Menu>
            <MenuTrigger asChild>
              <IconButton
                ref={trigger}
                label={`Actions for group ${group.name}`}
                tooltip="More actions"
                className="size-6 opacity-0 hover:bg-line-strong group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
              >
                <MoreIcon />
              </IconButton>
            </MenuTrigger>
            <MenuContent
              onCloseAutoFocus={(event) => {
                if (chose.current) {
                  chose.current = false;
                  event.preventDefault();
                }
              }}
            >
              <MenuItem
                onSelect={() => {
                  chose.current = true;
                  setRenaming(true);
                }}
              >
                Rename
              </MenuItem>
              <MenuItem onSelect={() => void api.actions.remove(group.id).catch(() => undefined)}>
                <span className="flex flex-col">
                  Delete group
                  <span className="text-meta text-faint">sessions go back to Recents</span>
                </span>
              </MenuItem>
            </MenuContent>
          </Menu>
        </>
      )}
    </div>
  );
}

/** The head of a new group while it is being named. Enter makes it, Esc or an empty name drops it. */
export function GroupDraftHead() {
  const api = useGroupsApi();
  const draft = useGroupDraft();
  if (api === null || draft === null) return null;
  return (
    <div className="flex items-center px-2.5 text-xs">
      <RenameField
        initial=""
        label="New group name"
        errorText={(error) => groupErrorText(error, "Could not make the group.")}
        onSave={async (name) => {
          const group = await api.actions.create(name);
          if (draft.moveId !== null) await api.actions.move(draft.moveId, group.id);
        }}
        onEnd={() => endGroupDraft()}
      />
    </div>
  );
}

/** A group: its head, then its rows (or the note that it is empty) unless it is folded. */
export function GroupSection({
  group,
  count,
  empty,
  children,
}: {
  group: SessionGroup;
  /** The sessions that pass the filters. */
  count: number;
  /** The group holds no session at all. */
  empty: boolean;
  /** The rows, given the id of the head that names them. */
  children: (headId: string) => ReactNode;
}) {
  const headId = useId();
  const bodyId = useId();
  const folded = useFoldedGroups().has(group.id);
  return (
    <div className="flex flex-col gap-1.5">
      <GroupHead group={group} count={count} headId={headId} bodyId={bodyId} />
      <div id={bodyId} hidden={folded}>
        {folded ? null : empty ? <p className="px-2.5 py-1 text-row-meta text-faint">Empty. Drag a session here.</p> : children(headId)}
      </div>
    </div>
  );
}
