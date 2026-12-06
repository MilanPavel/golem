---
title: The desktop app
description: Install the Golem Mac app, what the first run does, the menu bar, updates, and how to remove it.
---

# The desktop app

Golem for Mac is an app that keeps golem running in your menu bar, opens it in a window, and updates itself. It needs no admin password. Linux and Windows apps are coming soon.

## Install

1. [Download for Mac](https://github.com/MilanPavel/golem/releases/latest/download/Golem-darwin-arm64.dmg). It is a DMG for Apple silicon (M1 or newer), signed and notarized by Apple.
2. Open the DMG and drag Golem to Applications.
3. Open Golem.

If you prefer Homebrew: `brew install --cask golem-app` installs the same app. See [below](#beside-a-homebrew-install) before you use both.

## The first run

- **The app moves itself** out of Downloads or the DMG. It goes to `/Applications` when your account can write there, and to `~/Applications` when it cannot. Then it opens again from the new place.
- **One question** about the background service: "Golem runs in the background." *Start now and when I log in* installs a per-user launchd service, so a chat keeps going when you close the window. *Only while this app is open* runs golem only until you quit the app. Neither asks for a password.
- **The golem command** is optional. Choose "Install the golem command" in the menu bar to link `~/.local/bin/golem` to the app's copy, so `golem tui` works in a terminal. If `~/.local/bin` is not on your `PATH`, golem tells you the line to add. "Remove the golem command" takes the link away.

Then the page opens in the app's window. Setup, models, and your first chat are the same as in a browser: see [First chat](./first-chat.md).

## The menu bar

Closing the window does not stop golem. It keeps running, and the menu bar icon shows its state. The menu has:

- what golem is doing now, and the questions waiting for you, with Allow and Deny for an approval;
- **Ask golem…**, also on the shortcut Option-Space, which opens a small new-chat window on top;
- Open Golem, Pair an iPhone…, and Pause routines or Resume routines;
- Check for updates…;
- Install the golem command or Remove the golem command;
- **Stop Golem**: asks first, then removes the background service, so golem no longer starts at login;
- **Quit**: closes the app.

## Updates

The app checks for a newer version a minute after it starts, then once a day, and when you choose **Check for updates…**. Updates are signed; the app installs only an update whose signature matches its own key. It downloads the new app and swaps it in.

The background service restarts only when no answer is running, so an update never cuts off a chat. When it is ready, the menu says **Update ready: restart Golem**. Choose it, and the app starts again.

## Beside a Homebrew install

One install owns golem's background service. The formula (`brew install milanpavel/golem/golem`) and the cask (`brew install --cask golem-app`) share one launchd job, so install one of them, not both.

If a service is already running from Homebrew or from the archive, the app uses that one. It does not write a second service, and it skips the first-run question.

To switch from the formula to the app, run `golem uninstall` and `brew uninstall golem` first, then install the app. Your chats and settings in `~/.golem` stay.

## Remove it

1. If you linked the command, choose **Remove the golem command** in the menu bar.
2. Choose **Stop Golem**, then **Quit**. This removes the background service.
3. Drag `Golem.app` from Applications (or `~/Applications`) to the Trash. With the cask: `brew uninstall --cask golem-app`.
4. Optional: `rm -rf ~/.golem` deletes your chats and settings. Keys are in the macOS Keychain; see [Uninstall](./uninstall.md) for removing them.

Check that the service is gone:

```bash
launchctl list | grep dev.golem    # prints nothing
```
