# ADR-066: The desktop app is a Tauri shell around the unchanged release tree, and installs without admin rights

**Date**: 2026-12-05
**Status**: proposed
**Deciders**: Milan Pavel

## The idea

golem gets a desktop app for macOS first, then Linux, then Windows. The app is a [Tauri 2](https://tauri.app) shell. It carries the same release tree as every other install, `bin/` and `libexec/`, byte for byte ([ADR-019](019-single-binary.md), [ADR-021](021-release-signing.md), [ADR-022](022-homebrew-tap.md)). It starts nothing new. It shows the web UI from the local gateway on 127.0.0.1, signed in through `golem web --json`.

Nothing needs admin rights, on any system:

| System | The app goes to | The service is |
|---|---|---|
| macOS | `/Applications` when the user can write there, else `~/Applications` | a launchd agent |
| Linux | an AppImage or a tar.gz in the home folder | `systemd --user` |
| Windows | a per-user installer into `%LOCALAPPDATA%` | an `HKCU\...\Run` entry |

There is no MSI, no Windows service, no deb or rpm as the main format, and nothing in `/usr/local/bin`.

The app has one rule about the service: there is one owner. When a daemon already runs (Homebrew, an archive), the app uses it and writes no second job. The app looks for the daemon's socket first. It offers to install the service ([ADR-033](033-golem-offers-to-start-the-service.md)) only when none answers. The app opens the page the way `golem` does ([ADR-053](053-golem-opens-the-web.md)). Closing the window keeps golem running. Quit closes the app. "Stop Golem" is its own menu item.

The bundle identifier is `dev.heygolem.desktop` on all three systems. The job names stay `dev.golem.daemon` and `dev.golem.web`, so an installed job never has to change.

The CLI and the daemon learn a new install kind, `app`. A tree is the app's when its path is inside `<name>.app/Contents/Resources/`, or when `libexec/install-kind` holds the word `app`. The app's build writes that file, so Linux and Windows trees can say it too. `golem doctor` and `golem --version` show the kind, and the Info page shows it as "desktop app".

## What the code does today

Only the install kind exists. `install_info.install_facts` returns `homebrew`, `script`, or `dev`, and now also `app`. The kind travels in `setup.status` as `install.method`. The CLI has `isAppTree` for the same test, and it prints the kind in `golem --version` and `golem doctor` only when it is `app`, so the other installs print what they always did.

The app itself is not written. `apps/desktop` comes in ticket 25.2, and the first-run screen, tray, updates, and release in the tickets after it. Nothing in this record is shipped before them.

## Other shapes that lost

**A native Swift app.** It fits the Mac best, but it is a second code base per system. The web UI is already the main surface, so a shell around it costs far less.

**Electron.** It works the same on all three systems, but it carries a whole browser in every download. Tauri uses the system web view: WKWebView, WebView2, WebKitGTK.

**An MSI, a Windows service, deb and rpm packages.** Each asks for admin rights, and the app should install for a user who does not have them.

**The app writes its own service job.** Two owners of one job start two daemons, and the second fails on the lock forever, as with a Homebrew `service` block ([ADR-022](022-homebrew-tap.md)).

**Quit also stops golem.** A background assistant that dies with a window cannot answer an approval from the menu or a notification.

## What it costs

Tauri needs a web view the system provides. On Linux that is WebKitGTK, which not every desktop has. The app is a second place that owns a copy of the release tree, so a Mac can hold a Homebrew keg and the app at once. They share the one daemon job, so whichever version the job names is the one that runs. The Windows installer starts as a beta with the SmartScreen warning, until the price of a certificate for one person is known. `dev.heygolem.desktop` differs from `dev.golem.*`, so a person reading `launchctl list` sees two names for one product.
