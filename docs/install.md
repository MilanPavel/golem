---
title: Install
description: Install golem on your computer. The Mac app, Homebrew, the Linux app, or an archive. About five minutes.
---

<!-- The page follows the approved mock (golem-docs/mocks/install, variant A). The figures and the
     step cards are components in .vitepress/theme/install/. -->

<div class="kicker">Get started</div>

# Install golem

<p class="lede">About five minutes, on your own computer.</p>

<OsTabs>

<template #mac>

## Download the app

<DownloadCard />

<Steps>

<Step title="Drag Golem to Applications, or double-click it to open">

Open the download. A window shows Golem and your Applications folder. Either way works.

<Plate :n="1" caption="The download window"><DmgWindow /></Plate>

</Step>

<Step title="Choose how golem runs">

Golem asks one question. Most people keep the first choice, so a chat keeps going when the window is closed.

<Plate :n="2" caption="The first run"><FirstRun /></Plate>

</Step>

<Step title="Find golem in the menu bar">

Closing the window does not stop golem. Click the small golem at the top of your screen to open it, answer a question, or stop it.

<Plate :n="3" caption="The menu bar"><MenuBarMenu hl="open" /></Plate>

</Step>

<Step title="Add the golem command" optional>

For the terminal: open **Maintenance** in the menu and choose **Install the golem command**. It adds `~/.local/bin/golem`. Then:

<CopyCommand :lines="['golem tui  # chat in the terminal']" />

</Step>

</Steps>

## What the first run does

<div class="kv">
<div>The app</div><div>If you opened it from somewhere else, it moves itself to Applications, or to the Applications folder in your home folder.</div>
<div>Background</div><div>Starts golem for your user only (a launchd agent), so chats and routines keep going. Never a system service.</div>
<div>Command</div><div>Only if you ask: a link at <code>~/.local/bin/golem</code>.</div>
<div>Your data</div><div>Chats, memory and settings in <code>~/.golem</code>. Keys in your Keychain.</div>
</div>

## Updates

Golem updates itself. It checks once a day, and **Check for updates…** in the menu checks now. An update waits until no answer is running, so it never cuts off a chat.

## Coming from the old golem?

The first time the new app reads a key that an older golem saved, macOS asks once. Type your login password and choose **Always Allow**. It does not ask again after updates.

<Plate :n="4" caption="Once, after an upgrade"><KeychainPrompt /></Plate>

<Callout kind="note" title="Had golem from Homebrew before?">

The app uses the background service that is already there. To move to the app for good, see [removing the formula](./guide/uninstall.md) first. Your chats stay.

</Callout>

## Homebrew

If you use [Homebrew](https://brew.sh), pick one of these.

<BrewCards />

<Callout kind="danger" title="Formula or cask, never both">

They share one background service. To switch, [remove the one you have](./guide/uninstall.md) first. Your chats stay.

</Callout>

<Plate :n="5" caption="One service, one owner"><OneService /></Plate>

### After the formula

Run `golem`. It asks one question about the background service, then opens golem in your browser.

<CopyCommand :lines="['golem  # set up, then open golem', 'golem tui  # or chat in the terminal']" />

Update the formula with `brew update` and `brew upgrade golem`. The cask updates itself inside the app.

## In the terminal, without Homebrew

The Mac archive works like the Linux one: see the <GotoTab to="linux">Linux tab</GotoTab>, and pick Mac.

</template>

<template #linux>

## Download the app

<LinuxCard />

<Steps>

<Step title="Make it executable, then open it">

In a terminal, or in the file manager (Properties, then Allow executing as a program).

<CopyCommand label="Terminal" :lines="['chmod +x ~/Downloads/Golem-linux-*.AppImage', '~/Downloads/Golem-linux-*.AppImage']" />

</Step>

<Step title="Choose how golem runs">

Golem asks one question, as on a Mac. Most people keep the first choice, so a chat keeps going when the window is closed. It sets up a service for your user (`systemd --user`), a **Golem** entry in your applications menu, and the `golem` command in `~/.local/bin`.

</Step>

<Step title="Find golem in the tray">

Closing the window does not stop golem. The small golem in your tray opens it, shows what needs an answer (**Open the approval** takes you to it), or stops it. Some desktops, GNOME among them, need the AppIndicator extension to show a tray at all.

</Step>

</Steps>

<Callout kind="note" title="If the AppImage will not start: FUSE">

Older AppImages need the library FUSE 2, which Ubuntu 24.04 and Fedora no longer install. This one is built with the newer static runtime: it does not link FUSE 2, and when it cannot mount itself (no `fusermount`, or no `/dev/fuse`, as in a container) it unpacks itself into a temporary folder and runs from there. If it still stops with an error about `libfuse.so.2`, pick one:

- Install the library: `sudo apt install libfuse2t64` (Ubuntu 24.04), or `sudo dnf install fuse-libs` (Fedora).
- Run it unpacked: `./Golem-linux-x64.AppImage --appimage-extract-and-run`. It unpacks on every start, so it is slower.
- Use the `.tar.gz` of the release instead (`Golem-<version>-linux-x64-app.tar.gz`): unpack it anywhere in your home folder and run `Golem/AppRun`. It needs no FUSE.

</Callout>

## What the first run does

<div class="kv">
<div>The app</div><div>Keeps a copy of golem's files in <code>~/.local/share/dev.heygolem.desktop</code>, so the service keeps working wherever the AppImage is. An update replaces the copy.</div>
<div>Background</div><div>Starts golem for your user only (a <code>systemd --user</code> unit), so chats and routines keep going. Never a system service.</div>
<div>Command</div><div>A link at <code>~/.local/bin/golem</code>.</div>
<div>Menu entry</div><div>A <code>.desktop</code> file in <code>~/.local/share/applications</code>.</div>
<div>Your data</div><div>Chats, memory and settings in <code>~/.golem</code>. Keys in your system keyring (Secret Service: GNOME Keyring or KWallet).</div>
</div>

<Callout kind="warn" title="Only while you are logged in">

systemd stops your services when you log out. To keep golem running, run `loginctl enable-linger` yourself. golem never turns it on for you.

</Callout>

## Add key, and removing golem

**Add key…** in Settings opens a small dialog made by `zenity` (GNOME and most desktops) or `kdialog` (KDE), with the key hidden. If neither is installed, the button is not shown: use `golem auth set <provider>` in a terminal.

**Remove Golem…** in the tray removes the service, the menu entry, the command link and the app's own folders, and moves the AppImage to the trash. The second choice, **Remove Golem and my data**, also moves `~/.golem` to the trash and deletes golem's keys from the keyring (this needs `secret-tool`, from `libsecret-tools`). It asks with `zenity` or `kdialog` too.

## Updates

Golem updates itself. It checks once a day, and **Check for updates…** in the tray checks now. The update replaces the AppImage file where you put it, once no answer is running. The tar.gz does not update itself: download a new one.

<a id="in-the-terminal"></a>

## Install in the terminal

Without the app: a folder of files in your home folder, and a background service for your user. Nothing needs `sudo`.

<TerminalSteps />

<Callout kind="warn" title="Only while you are logged in">

systemd stops your services when you log out. To keep golem running, run `loginctl enable-linger` yourself. golem never turns it on for you.

</Callout>

Logs: `journalctl --user -u golem-daemon`. Without a user systemd (a container, some minimal setups), `golem install` fails with the systemctl message: run `golem-daemon run` yourself, or use the container below.

## In a container

On a server, golem also runs from a container image, published with each release.

<CopyCommand :lines="['docker run -v golem-data:/data -e ANTHROPIC_API_KEY=… ghcr.io/milanpavel/golem']" />

[Serve your agent](./guide/serve.md) has the details.

</template>

<template #windows>

## Coming soon

<WindowsSoon />

Until then, golem runs on a Mac, and in the terminal on Linux or a Linux server.

</template>

</OsTabs>

## Next

<div class="next">
<a href="/guide/first-chat"><b>Your first chat</b><span>Pick a model and ask golem something.</span></a>
<a href="/guide/models"><b>Models and API keys</b><span>Local models, or a key from a provider.</span></a>
<a href="/guide/uninstall"><b>Uninstall</b><span>Remove golem, keep or delete your chats.</span></a>
</div>

### When something is wrong

Run this first. It checks the whole install and prints a fix under each problem.

<CopyCommand :lines="['golem doctor']" />

| What you see | What to do |
|---|---|
| `golem: command not found` | The `~/.local/bin` folder is not on your `PATH`. Add it, then open a new terminal. For Homebrew, run the "Next steps" commands the Homebrew installer printed |
| The chat says `reconnecting` | The daemon isn't running. Run `golem status`, then `golem daemon start` |
| `needs key` in red | Run `golem auth set <provider>`, or `/login <provider>` in the chat |
| A local model doesn't answer | Run `golem doctor`. golem starts Ollama itself. If it doesn't start, look in `~/.golem/logs/ollama.log` |
| macOS asks whether golem may use a Keychain item | Choose Always Allow. It asks once per key, the first time golem reads a key that an older version saved. It does not ask again after updates |
| `brew install` stops for a few minutes after "Installing golem" | Homebrew is asking `api.github.com` whether the tap is private, and your network blocks that address. Wait, or run `brew analytics off` once to skip the question |
| Anything else | Run `golem daemon logs` |

Settings are in `~/.golem/config.toml`. [Models and API keys](./guide/models.md#settings) lists them all.
