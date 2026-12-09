---
title: Uninstall
description: Remove golem, its background jobs, your keys, and optionally your chats and Ollama. The app can remove your data too.
---

<!-- The page follows the approved mock (golem-docs/mocks/install/uninstall.html). The kind cards,
     the figures and the red zone are components in .vitepress/theme/install/. -->

<div class="kicker">Get started</div>

# Uninstall golem

<p class="lede">Pick how you installed golem. Your chats and keys stay, unless you remove them on purpose at the end.</p>

<KindCards>

<template #tell>

<details class="tell">
<summary>Not sure which one you have?</summary>

| You see | It is |
|---|---|
| Golem is in Applications and in the menu bar | The app, or the cask |
| `brew list --cask golem-app` prints files | The cask |
| `brew list golem` prints files | The formula |
| `which golem` shows `~/.local/opt/…` | The archive |
| `golem doctor` | Names the install in its first lines |

</details>

</template>

<template #app>

## Remove the app

<Steps>

<Step title="Choose Maintenance › Remove Golem… in the menu bar">

It stops the background service the app installed, removes the `golem` command link if it points into the app, deletes the app's own files, and moves Golem to the Trash. Your chats in `~/.golem` and your Keychain items stay.

The dialog has a third button, **Remove Golem and my data**. It does the same, asks once more, then moves `~/.golem` (or the folder `GOLEM_HOME` names) to the Trash and deletes the keys golem saved in the Keychain. You can take the folder back from the Trash. The keys are gone for good. It does not touch Ollama and its models, or Claude Code's `~/.claude`. If Homebrew or another install on your computer uses the same `~/.golem`, it loses its chats too.

<Plate :n="1" caption="Menu bar › Maintenance › Remove Golem…"><MenuBarMenu hl="remove" /></Plate>

</Step>

</Steps>

### Or by hand

If the menu is not there (an older version, or the app does not start), do the same yourself.

<Steps>

<Step title="Stop Golem">

In the menu bar, open **Maintenance** and choose **Stop Golem**, then confirm. golem stops running in the background and no longer starts when you log in.

<Plate :n="2" caption="Menu bar › Maintenance › Stop Golem"><MenuBarMenu hl="stop" /></Plate>

<Plate :n="3" caption="Confirm"><StopDialog /></Plate>

</Step>

<Step title="Quit">

Choose **Quit** in the same menu. The icon leaves the menu bar.

</Step>

<Step title="Drag Golem to the Trash">

It is in `Applications`, or in the Applications folder in your home folder.

<Plate :n="4" caption="Applications › Golem › Trash"><TrashFigure /></Plate>

</Step>

<Step title="Remove the golem command" optional>

Only if you added it.

<CopyCommand :lines="['rm -f ~/.local/bin/golem']" />

</Step>

<Step title="Remove the app's own files" optional>

A few small files: window size, cache, web storage. Not your chats.

<CopyCommand label="Terminal" :lines="['rm -rf ~/Library/Application\\ Support/dev.heygolem.desktop \\', '       ~/Library/Caches/dev.heygolem.desktop \\', '       ~/Library/WebKit/dev.heygolem.desktop']" />

</Step>

</Steps>

</template>

<template #cask>

## Remove the cask

<Steps>

<Step title="Stop Golem">

In the menu bar, open **Maintenance** and choose **Stop Golem**, then confirm. golem stops running in the background and no longer starts when you log in.

<Plate :n="1" caption="Menu bar › Maintenance › Stop Golem"><MenuBarMenu hl="stop" /></Plate>

<Plate :n="2" caption="Confirm"><StopDialog /></Plate>

</Step>

<Step title="Quit">

Choose **Quit** in the same menu. The icon leaves the menu bar.

</Step>

<Step title="Uninstall with Homebrew">

<CopyCommand :lines="['brew uninstall --cask golem-app']" />

</Step>

<Step title="Remove the golem command" optional>

Only if you added it.

<CopyCommand :lines="['rm -f ~/.local/bin/golem']" />

</Step>

</Steps>

<Callout kind="note" title="Stop first">

If you uninstall before **Stop Golem**, the background service keeps running. See [If golem is already gone](#if-golem-is-already-gone).

</Callout>

</template>

<template #formula>

## Remove the formula

In this order: `golem` has to be there for step 1.

<Steps>

<Step title="Stop the background service">

Removes golem's service and its web page.

<CopyCommand :lines="['golem uninstall']" />

</Step>

<Step title="Uninstall with Homebrew">

<CopyCommand :lines="['brew uninstall golem', 'brew untap milanpavel/golem  # if you have no cask from it']" />

</Step>

</Steps>

</template>

<template #tar>

## Remove the archive

<Steps>

<Step title="Stop the background service">

Removes the systemd user units on Linux, or the launchd agents on a Mac.

<CopyCommand :lines="['golem uninstall']" />

</Step>

<Step title="Delete the files">

<CopyCommand label="Terminal" :lines="['rm -rf ~/.local/opt/golem', 'rm -f ~/.local/bin/golem']" />

</Step>

</Steps>

</template>

</KindCards>

## Check that it is gone

<CopyCommand label="Terminal" :lines="['launchctl list | grep dev.golem  # Mac: prints nothing', 'systemctl --user list-units \'golem*\'  # Linux: lists nothing', 'which golem  # prints nothing']" />

### If golem is already gone

You removed the program first, and the background service still runs. Stop it by hand:

<CopyCommand label="Mac" :lines="['launchctl bootout gui/$(id -u)/dev.golem.daemon', 'launchctl bootout gui/$(id -u)/dev.golem.web', 'rm -f ~/Library/LaunchAgents/dev.golem.*.plist']" />

`bootout` prints an error for a service that is not there. That is fine.

<RemoveZone>

<Steps>

<Step title="Delete the keys">

Easiest while `golem` is still installed:

<CopyCommand :lines="['golem auth list  # what has a key', 'golem auth remove anthropic  # repeat for each']" />

Already uninstalled? Open Keychain Access, search for **golem**, and delete each item. Or once per item:

<CopyCommand :lines="['security delete-generic-password -s golem -a anthropic']" />

<div class="accts">Items are named <code>&lt;provider&gt;</code> <code>mcp/&lt;name&gt;</code> <code>hook/token</code> <code>relay/identity</code> <code>relay/noise</code></div>

</Step>

<Step title="Delete your chats and settings">

<CopyCommand danger label="Deletes all chats" :lines="['rm -rf ~/.golem']" />

See [Where the data lives](../ops/run.md#_8-where-the-data-lives) for what each file is.

</Step>

<Step title="Remove Ollama and its models" optional>

Only if golem installed it and nothing else uses it. Models take several GB.

<CopyCommand :lines="['brew services stop ollama', 'brew uninstall ollama', 'rm -rf ~/.ollama  # the downloaded models']" />

</Step>

</Steps>

</RemoveZone>
