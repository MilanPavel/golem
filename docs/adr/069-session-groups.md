# ADR-069: Groups of sessions live in the daemon, and a session is in at most one

**Date**: 2026-12-13
**Status**: accepted
**Deciders**: Milan Pavel

## Context

Phase 28 (#2580) gives the web UI a sessions list that starts with recent sessions and lets a person keep their own groups. A group is a name and a set of sessions. Several browsers, the desktop app, and later the phone and the TUI show the same sessions, so they should show the same groups.

What the code does today:

- **A session is a projection of its events.** The `sessions` table is rebuilt from the event log. A title is an event (`session.updated`).
- **Browser preferences are per browser.** The web UI keeps its other list settings in `localStorage` (Phase 28 contract), which one browser sees and no other does.
- **Summaries already reach every watcher.** A connection that called `session.list` with `watch` gets a `session.summary` for each change to any session. Other lists (`data.changed`, `providers.changed`) go to every connection as a notification that is not stored.

## Decision

- **The daemon keeps the groups.** A table `session_groups` (id, name, a folded `name_key`, position, created) and a nullable `sessions.group_id`. They are stored in `golem.db`, not in browser storage, so every client and every browser sees the same ones.
- **A session is in at most one group.** `group_id` is one column. A group is not a tag. A session in a group leaves Recents in the web UI. A Claude Code session may be in a group, because the group is golem's own bookkeeping and the transcript is not touched.
- **It is not an event.** A group is not part of what a conversation said, so it is not in the session's event log, and a fork does not copy it. The column is written directly, like the helper's `copy_path`.
- **Commands.** `group.list`, `group.create`, `group.rename`, `group.delete`, and `session.move` (`group_id` null for none). All are `device` access, like `session.rename`, and all are allowed in serve mode, because they write state and not a definition. A group name is trimmed, 1 to 60 characters, and two groups may not share a name, compared without case. A bad name or an unknown group is `-32602` with a `reason` (`name_blank`, `name_too_long`, `name_taken`, `group_not_found`). An unknown or closed session in `session.move` is `-32003`.
- **Tell the clients.** `SessionSummary.group_id` is the session's group. `session.move` and the deletion of a group send the changed sessions' summaries to the watchers, so no new plumbing is needed for them. A change in the list of groups itself is the notification `group.changed` to every connection, with the whole list in order. It is not stored.
- **Delete.** Deleting a group sets `group_id` to null on its sessions. Closing or deleting a session needs no step: the group does not count its members.
- **Order.** Groups have a `position`, new ones last. This record adds no command to reorder them. The field leaves room for one.

Protocol minor 229 adds these commands, the notification, and `group_id`.

## Alternatives Considered

### Alternative 1: Groups in the browser's localStorage

- **Pros**: no protocol change.
- **Cons**: each browser has its own groups, and the desktop app and the phone cannot see them.
- **Why not**: the point of a group is that you find a session in the same place everywhere.

### Alternative 2: A tag list on each session

- **Pros**: one session in many groups.
- **Cons**: a list needs one place to put a session, and a session in two groups shows twice.
- **Why not**: a person who groups sessions wants a folder, not a label.

### Alternative 3: A `session.updated` event with the group

- **Pros**: attached clients hear it, and it replays.
- **Cons**: a fork and a replay would carry a person's tidying into the conversation. A Claude Code session's log is golem's copy of a file it does not write.
- **Why not**: the summary already reaches every client that lists sessions.

## Consequences

### Positive

- Every client sees the same groups, with no change to the event log.
- A client that ignores `group_id` keeps working.

### Negative

- A client that does not watch the list hears the group of a session only when it lists again.
- The group of a session is not in its history.

### Risks

- A group deleted on one browser while another shows it: the other gets `group.changed` and the new summaries, and should drop it.
