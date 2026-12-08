# ADR-067: On Windows the daemon listens on loopback TCP behind a token file, and an HKCU Run entry starts it

**Date**: 2026-12-05
**Status**: proposed
**Deciders**: Milan Pavel

## Context

On macOS and Linux the daemon listens on a Unix socket in `run/`, mode 0600, so only the user can talk to it ([ADR-066](066-desktop-app.md) needs the same on Windows, without admin rights). Windows has two ways to get there: a named pipe (`\\.\pipe\golem-<user>`) with a user-only ACL, or loopback TCP with a secret. The service must also install without admin rights.

## Decision

**Transport.** The daemon binds `127.0.0.1` on a free port and writes `run/golem.sock` as a small JSON file: `{"host", "port", "token"}`. The token is 32 random bytes. The file is written whole (temporary file, then rename) after the bind and deleted on exit. A client reads the file, connects, and sends the token as its first line; the daemon compares it in constant time and drops any connection that does not send it within five seconds. After that line the protocol is unchanged (no protocol bump; the token line is part of the transport, like a Unix socket's file mode).

`run/golem.sock` keeps its name and its job as the file whose existence says "a daemon is up", so the checks that wait for it, find it replaced, or find it gone work as before. The file sits in `%LOCALAPPDATA%\golem`, which only the user, SYSTEM, and administrators can read. In code this is `Endpoint("tcp", <path to that file>)`.

**Service.** An `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` value `GolemDaemon` holds the command line. It starts the daemon at logon. `start` launches the daemon at once, detached, unless one answers. `stop` sends `daemon.shutdown` and waits for the daemon to go. Nothing restarts a daemon that dies between logons: `golem` and the desktop app call `start` when nothing answers ([ADR-033](033-golem-offers-to-start-the-service.md)).

**Lock.** The pid lock is `msvcrt.locking` on one byte far past the pid text (a locked range cannot be read, and the loser of the race reads the holder's pid). Windows drops it when the process exits.

**Notifications.** The Windows platform reports notifier `none`; `golem doctor` says so. A toast needs an app identity that the per-user install does not set up yet.

## Alternatives Considered

### A named pipe with a user-only ACL

- **Pros**: no port, nothing for another process to probe, Node's `net.connect` takes the pipe path as is.
- **Cons**: asyncio has no public API for it. `ProactorEventLoop.start_serving_pipe` creates the pipe with the default ACL, which lets Everyone read, and gives no way to pass a security descriptor. Restricting it means subclassing asyncio's private `PipeServer` and calling `CreateNamedPipe` with an SDDL through `ctypes`, which depends on private names that change between Python versions and cannot be tested off Windows.
- **Why not**: the security of the whole daemon would rest on private asyncio code that no developer machine here can run. `Endpoint` keeps a `pipe` kind, so this can come back when it can be tested.

### A scheduled task with a logon trigger

- **Pros**: can restart a task that fails; the standard Windows way.
- **Cons**: `schtasks /create /sc onlogon` is documented to need elevation for the logon trigger, and is widely reported to fail with "Access is denied" for a standard user. This was not run on a Windows machine for this record.
- **Why not**: the install must not need admin rights. A task is the upgrade path if a standard user is shown to be allowed.

### A Windows service

- **Why not**: needs admin to install, and runs outside the user's session and profile.

## Consequences

### Positive

- Public asyncio APIs only, and the same code is tested on macOS and Linux with the fake platform.
- The existing socket-file checks keep working.

### Negative

- Any process of the same user can read the token file and connect: the same trust as a Unix socket in the user's home. Another local user can reach the port but has no token.
- A port is open on loopback while the daemon runs.
- Nothing restarts a crashed daemon until the next `golem` or app start.
- Run only on a CI runner so far, not on a real Windows machine. The CI job `windows` is part of the required check: it runs a short smoke set (`windows-smoke.txt`, about 200 tests). The whole daemon suite, minus the tests marked `posix_only`, runs on push to main and nightly (`windows-full.yml`), and a failure there opens or updates one issue.
