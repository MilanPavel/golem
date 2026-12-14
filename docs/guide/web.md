---
title: The web UI
description: Open golem's chat in your browser with golem, and what the page can do today.
---

# The web UI

`golem` opens golem's chat in your browser. It talks to the same daemon as the terminal, so every chat is in both: start in the terminal, carry on in the browser, or watch one answer stream in both at once.

![The web UI in the slip theme](../images/web-chat-slip.png)

## Open it

```bash
golem
```

`golem web` does the same. It is kept as an alias, so older notes and habits still work.

golem starts a small server on `127.0.0.1:7480`, opens the page in your browser, and keeps running until you press **Ctrl-C**. With no daemon running, it first asks to start golem's service. On a first run, that one question in the terminal (keep golem running?) is the only setup there; the page then opens on `/welcome`, where you pick how golem thinks, a model, and some tools. A send with no model sends you back to `/welcome` and keeps your message, and `/setup` opens Settings → Setup. The web has no setup dialog.

| Option | What it does |
|---|---|
| `--port N` | Serve on another port |
| `--no-open` | Print the link instead of opening the browser |
| `--json` | Print the link, the port, and the pid as JSON, for scripts |

When it opens the browser, golem prints `Chat in the terminal: golem tui`. Over SSH, with `SSH_CONNECTION` set, it opens no browser and prints the link.

Run `golem` again while one is running, and it opens the same server instead of starting a second one. If that server runs an older golem than the one you typed, `golem` says so on stderr; stop it with Ctrl-C and run `golem` again.

`golem web serve [--port N]` runs the server in the foreground with no browser, no token in its output, and no question about the service. It is for a background job to run, not for typing. It exits with code 75 when a `golem` already serves the port.

## What you can do today

- **Choose a folder for a new session** from the folder chip: pick one of your earlier folders, or `Choose a folder…` to browse your home folder, filter it, or type a path.
- **Choose a model for a new session** with the chip next to the folder chip on the empty screen, or with `/model`. It shows the default until you pick another. The pick is for that session only, and a refused model shows under the chips.
- **Sessions** in the panel beside the chat: your recent ones, your own groups, and a filter menu. It is the same list as `/sessions` in the terminal, and [The sessions panel](#the-sessions-panel) says how it works.
- **Read a chat:** answers in a book serif, with highlighted code. The tools of a turn fold into one line under the answer, such as `searched the web · 3 GitHub calls, 1 failed`, with a dot for each; click it to open the steps, and each step opens into its arguments and output. A failed tool is always on that line, and a tool waiting for you keeps it open. A helper that golem started with `delegate` is one step with one line of its own, such as `explorer · qwen3:27b · read 14 files · 1m 12s · returned 620 tokens` (while it works: `explorer · qwen3:27b · reading src/router.py…`); open it to see the helper's own steps, indented, and its answer. In Quiet it is only the line. The helper's text is never a chat message: its answer is the tool's result. The Quiet, Normal and Verbose switch in the top bar (or `/detail`) sets how much shows, and Settings › Chat sets it for every chat ([below](#settings-›-chat)). The footer under the answer adds the model, `local` for a model on your machine, the tokens the run used, and golem's estimate of its cost, such as `11m 33s · 18 steps · qwen3:27b · local · 4.1K tok · $0.00`, with the helper's tokens and cost counted in and `1 helper` at the end when the turn used one; a session from before golem kept costs shows what it has. A reply that thought first has a line above it, such as `thought for 12s`, that you click to read the thinking. `/thinking` hides that line or brings it back, and the page remembers the choice; it only changes what you see, while `think` in the model dialog's Tune view is what the model is asked to do.
- **Write:** the composer sends a message, keeps your history, takes pastes, and stops an answer.
- **See what golem is doing:** the pixel golem's eyes, the tab's icon, and its title follow the chat's state: idle, working, waiting for you, or failed.
- **See and fix your setup** in Settings → Setup: a card for each part, with a mark and a word (`done`, `needs attention`, `failed`), the detail, and the fix beside it.
  - **Engine:** `Install Ollama` installs it with Homebrew and shows what it prints under the row; `Start Ollama` starts it. With no Homebrew, the row links to ollama.com/download.
  - **Model:** `Change…` opens the model list, where `Make default` picks the model new sessions start on.
  - **Service and keys** are commands to copy, such as `golem daemon install` and `golem auth set anthropic`, with `Check again`. The page never installs a service or takes a key.
  - **Run setup again** walks the steps from the start.
- **Change how golem picks a model** in Settings → Routing. The page explains itself, and every setting saves when you change it; an unusable value shows its reason at the setting and writes nothing. `config.toml` keeps your comments. The parts, top to bottom:
  - **Right now:** one short text that says what golem does with the settings as they are, and rewrites itself on every change.
  - **How a new chat picks its model:** three cards with a picture each, `Auto`, `Local only` and `Pinned`. This is the route of a new chat.
  - **The path of a turn:** `Local`, the gate, `Budget` and `Frontier` as steps that rise from left to right (stacked on a phone). Each step has a price tag, a model picker (`Auto · <model>` means golem picks) and facts: who picked, window, provider. A step with no ready model is dashed and has `Add an API key`, which opens Settings › Models. golem never picks a `Frontier` model by itself: when frontier models are ready but none is chosen, the step says so and has the picker (`Choose a model`). The gate says `asks once`, `asks every time`, `closed`, `closed · local only` or `not used`; clicking it scrolls to the paid gate. On `Local only`, or with `Never pay`, the paid steps are dimmed; on `Pinned` the whole path is, with a note. Under the path, `Try it` has five situations; pressing one lights the steps the turn passes and says in a sentence what golem does. `More` holds the price limit of the budget tier.
  - **The paid gate:** `Ask once per chat`, `Ask every time` or `Never pay`; the limits per day and per chat (empty means no limit), a meter of today's spend against the day limit, and what happens when a limit is reached: stay local, or ask you.
  - **Exceptions and small jobs:** the folders that never leave this Mac (`Add a folder`, remove with the cross), and the model for titles, summaries and the explorer. `Automatic` is the chat's own model on a local chat, and the cheapest ready budget model on a hosted chat.
  - **Context window and long chats:** a dashed card at the end, with chips such as `32K window · auto`, `clear at 70%` and `summarise at 85%`, and a button `Settings › Context →`. The long-chat settings are on their own tab, next to this one.
- **Set how much a model can see** in Settings › Context, the tab after Routing. It opens with a lead, `How much a model can see at once, and how golem keeps a long chat inside it.` Every setting saves when you change it, as on Routing. The parts, top to bottom:
  - **Right now:** one short text that says what golem does with the settings as they are, for example `qwen3:14b gets a 32K window; claude-sonnet-4.5 has 200K, set by Anthropic. On any model, 4K stays free for the reply. At 70% full golem clears old tool results, and at 85% it summarises earlier turns.` Under it: nothing is deleted, and when a local chat still does not fit, the routing path steps up to a hosted model.
  - **Window size** (tagged `Local models only`): how many tokens a model on this Mac can see at once. A hosted model's window is set by its provider. The choices are `Auto` (golem plans it from the model and this Mac's memory), `Fixed` (one number of tokens, 512 to 262144) and `Ollama's` (golem sends no window, so Ollama picks its own). `Fixed` warns that it is one size for every local model, and that golem does not check it against memory. A model's own setting in its model chip wins over this choice. Beside the choice, a table lists the window each local model gets.
  - **When the window fills up** (tagged `All models`): clearing and summarising run on every model with a known window, hosted ones too. When a hosted model is ready, a `Show it on` switch draws the bar for the local model or for that hosted model; the settings are the same for both, because they are shares of each model's window. The bar is the whole window in four parts: room to work, step 1, step 2, and the reply reserve, with a marker where each step starts. Under it are the controls of each part. `Step 1` clears old tool results: a slider for where it starts, and how many of the newest results are kept. `Step 2` summarises earlier turns: a slider for where it starts, and how many of the newest turns are kept. `Always` is the reply reserve, the room kept free for the answer. When no window is known for the model, the bar says so and is not drawn.
  - **How a long chat plays out:** folded away. A chart of how full the window gets, and what each step does to it.
  - **Exact numbers:** folded away. `Clear at`, `clear to`, `summarise at`, the reply reserve in tokens, and how long Ollama keeps the model loaded (local models only). It opens by itself when one of its fields has an error.
- **See what it costs** in Settings → Usage (`/cost` opens it): tiles for today and the last 7 days, and for what running locally saved, with the model whose prices it is measured against. Seven bars, one a day, stack local and paid tokens. A table lists each model with its tier, calls, tokens, and cost. With no calls yet it says `No model calls yet.` Every number comes from the daemon, the same as `golem cost` prints.
- **Tune a local model** from its row in the model dialog (the model chip, or `/model`). An installed local model shows a `Tune` button while you point at it or highlight it. The dialog then shows that model's options in place of the list, with `←`, `Esc`, or `Done` to go back; the list keeps its place, and the row's fit is read again, since the context size changes it. There is one slider for each option, such as temperature and context size, `Keep loaded` is a list of times, and a model that can think also has a `Think` list, `off` and `on` or the levels `low`, `medium`, and `high`, that is left unset until you pick one. Under the rows, the focused option says what it does, in the same words as `/tune` in the terminal, and a row says `model default X` when it is not at the model's own value. The context size of a model with no `num_ctx` of its own says `set by Ollama when it loads` and has no thumb until you move it, which starts it at 8192. The four presets, `Precise`, `Balanced`, `Creative`, and `Long memory`, set several options for this chat at once and light the rows they moved; `Save these for the model` keeps what this chat has changed. Beside the context size, a note such as `+1.1 GB · fits` says what the window costs in memory, and whether it fits, is tight, or is too big for this Mac. `Save for this model` keeps a change in `config.toml` for every chat on the model, and `This session only` keeps it for this chat; for a model this chat does not use, every change is saved. A change is sent a moment after you stop moving the slider and applies from the next message, `Reset` on a row takes one back, the `Reset` at the bottom takes back all of them, and a change made in an attached terminal shows here at once, and the other way round. For the model this chat uses, `Try again with these settings` asks your last question again in a copy of the chat, named `try · <title>`, with the values in use. The new answer streams under the rows with the first line of the old one above it, `Open the try session` opens the copy, and this chat stays as it was. Tuning is for local Ollama models; a hosted model has no button. When a chat's local model runs with options changed from its own, a chip such as `temp 0.2 · top_p 0.9` sits before the `ctx` chip. It names at most three, then `+N`, leaves out the context size, and opens the Tune view of the chat's model.
- **See and change how a chat picks its model** with the route chip, left of the permission chip. It says `pinned`, `local`, or `auto` (the permission mode has its own word `balanced`; the route has none). On `auto` the model chip in the top bar reads `auto · llama3.2:3b`, the model the next turn starts on (the model that wrote the last answer once there is one); its tooltip says `golem picks the model on auto. Choose one to pin this chat.`, and choosing a model there pins the chat, so the route chip then says `pinned`. The new-chat screen shows the same on `auto`, and a model chosen there makes the new chat `pinned`. The route chip opens a popover with a three-way switch, `Pinned`, `Local only`, `Auto`, which applies from the next turn. Under it, on `auto`, `The ladder` lists one row for each tier, `local`, `budget`, and `frontier`, with the model golem uses there and `ready · free`, `ready · $0.28 / M in`, or `needs key`; a row that is not ready is grey, and a missing key has an `Add key` link to Settings. On `local` and `pinned` there is no ladder: `The model` shows one row, the local model on `local` and the chat's own model on `pinned`. Two thin bars show `Today $0.42 of $2.00` and `This session $0.03 of $0.50` against the `[budget]` caps; with no caps they show the amounts only. The spend is read when the popover opens, not while it is open. `Routing settings` opens the config file. When a turn ran on a model other than the chat's own, its footer starts with a note before the model, such as `↑ deepseek-chat · did not fit in 32K`; the arrow means a higher tier. In the trace, the run and its first model call have a `Route` block: `Route: auto · reason: fit` and a table of the models that were considered, with their tier and what happened to each. When a local model will take more than a minute to a first token, a line above the composer says so, such as `≈ 3 min to first token on qwen3:27b`; on `auto` with a ready budget model it adds how long that model would take and about what it would cost. The model dialog tags each model `local`, `budget`, or `frontier`. **Try a weak answer again on a stronger model:** on route `auto`, when the chat is idle and a ready model sits above the one that wrote the last answer, the footer of that answer ends with `↑ stronger model` (its tooltip says `Try again on deepseek-chat`; `/stronger` does the same). It sends the same question again as a new turn, one tier up, for that turn only: the old answer stays above, the chat's own model and route do not change, and the next turn is back on the local model. A paid model asks first, as it does for any paid step. The new answer's footer says `tried again on deepseek-chat`. When no stronger model may run, you see `No stronger model is ready. Add a key in Settings.` and no turn starts.
- **See a model download** in the sidebar, above Settings, on every screen, even when the download began in the terminal. Press it to open the models.
- **Trace a session:** read how an answer was made, model call by model call. See [Trace a session](#trace-a-session).
- **Two themes:** slip (light) and kiln (dark). The kiln colours are a warm dark grey, not near-black. The switch at the bottom of the sidebar picks one, or follows your system. Settings › Appearance also chooses the fonts, the text size and the shape of a session row ([Settings](./settings.md#appearance)).

The web UI is new, and it grows step by step in [Phase 10](https://github.com/MilanPavel/golem/issues/150). **Approvals, diffs, and the todo drawer** come next. Until then, answer an approval in the terminal: run `golem tui` in the same folder, and the waiting question is there. After that come models and a command palette, then settings, a layout for phones, and installing the page as an app.

## The sessions panel

The panel beside the chat lists your sessions. It starts calm: golem's own sessions, one line each, with the newest on top.

![The sessions panel in the slip theme: a short Recents list, with a View all row at the end](../images/web-sessions-recents-slip.png)

![The same panel in the kiln theme](../images/web-sessions-recents-kiln.png)

**Recents.** The list is flat, with no time headings. It shows the 8 newest sessions, and `View all · N` at the end opens the whole list. A row is the title and when it last moved. A small dot shows a session that is working or waiting for you; an idle one has none. Point at a row to see its folder, and press `⋯` for its menu. A fork stays under the session it came from, and a helper keeps its own card. The head, `Recents`, folds the list.

**Claude Code sessions are hidden at first.** When you have some, a quiet line under the list says `3 Claude Code sessions hidden` with a `Show` button. Press it and they join the list with Claude's mark. [Claude Code in golem](./claude-code.md#show-its-sessions-in-the-list) has the other ways.

**The filter menu.** The button at the end of the field, `Filter options`, has six rows. Each opens a short list, and each choice is kept in this browser.

| Row | Choices | Starts on |
|---|---|---|
| Source | Everywhere, golem, Claude Code. It shows only when you have Claude Code sessions | golem |
| Last activity | 1d, 3d, 7d, 30d, All | All |
| Status | All, Working, Waiting for you | All |
| Group by | None, Time, Folder | None |
| Sort by | Last activity, Name | Last activity |
| Show in Recents | 5, 8, 10, 20, All | 8 |

A choice that is not the starting one shows as a small chip under the field, such as `7d ×` or `By folder ×`, and a dot sits on the button. Press the `×` to put that choice back. Typing in the field searches every session that passes the menu, not just the ones in Recents. `Group by Time` brings back the time headings, and `Folder` heads the list by folder.

**Groups.** A group is a list of your own, above Recents. Use one to keep the sessions of a job together.

![The sessions panel with two groups, one of them empty, above Recents, in the slip theme](../images/web-sessions-groups-slip.png)

![The same panel in the kiln theme](../images/web-sessions-groups-kiln.png)

- **Make one** with the new group icon beside `Sessions`, or `New group` in the filter menu. Type a name and press `Enter`; `Esc`, or an empty name, drops it. A name is 1 to 60 characters, and two groups cannot share a name (capitals do not count). The page says what is wrong beside the field.
- **Put a session in one** from its menu: `Move to group` lists your groups, and `Remove from group` takes it out. Or drag the row onto a group's head. A session is in one group at most, and while it is in one it is not in Recents. A Claude Code session can be in a group too, and it shows there even when Recents hides it.
- **Rename or delete** from the group's menu. `Delete group` keeps the sessions: they go back to Recents.
- **Fold** a group by pressing its head. The page remembers which are folded.
- **Order:** the groups stay in the order you made them. They cannot be moved yet.

The chat's title shows the group's name as a small tag. Groups live in the daemon, so every browser sees the same ones ([ADR-069](../adr/069-session-groups.md)). A daemon older than this page shows no group controls.

**All sessions.** `View all` opens `/sessions`, a page of every open session, with a search field, the same menus (without Show in Recents) and a count such as `20 of 30 sessions`. Each row has the title, the folder, `Updated 3h ago`, its status and a menu with Rename and Close. It draws 50 rows, and `Show more` adds 50. The command palette has an `All sessions` row too. When nothing matches, `Clear filters` puts the menus back.

## The composer row

The row under the message box holds the chips for the session. From the left:

- **Model:** the model for the next turn. On the empty screen it is the model the new session starts on.
- **Folder:** where golem works. Press it to choose another.
- **Branch:** the git branch of that folder. It shows only when the folder is in a repo.
- **Context, mode and Send:** how full the model's window is, the permission mode, and the send button.

The row stays on one line. On a narrow screen the chips shrink to their icons.

**A session keeps its folder and its branch.** The folder chip of an open session is read only. Its menu offers a new session here, a new session in another folder, and a copy of the path. When golem runs on your Mac, `Open in Finder` shows the folder there.

**Start a new session on another branch.** On the empty screen, press the branch chip and pick a branch, or type a new name to create one. When you send, golem switches the folder to that branch and starts the session there. Changes you have not committed go along to the new branch. If git cannot switch, the session does not start, and the page shows what git said.

In an open session, the branch menu says `This session stays on main.` Each other branch says `New session ↗`. Pick one to start a new session on it, with the same rule.

**Choose a folder.** The folder menu lists your earlier folders and the worktrees of the repo you are in. You can also type a path, such as `~/code/app`, and press `Use ~/code/app`. When golem runs on your Mac, `Choose folder…` opens the macOS dialog. Anywhere else, `Browse…` opens golem's own folder browser, which lists your home folder.

**The branch changed.** If the branch changes under a session, for example when you switch in a terminal, golem adds a note to the chat: `The branch changed from main to feature. Files may differ from what golem read.` The chip follows the new branch.

## Pictures

You can put a picture in a message. Paste one into the message box, drop one on it, or press `+` in the row, then **Add pictures or files** (`⌘U`, or `Ctrl+U` off a Mac; it also works while you are typing in the box), and choose a file. Each picture shows as a square tile above the text, 96 pixels wide, with the picture filling it. The name and the size are in the tooltip, not on the tile. You can add several, and the row scrolls sideways when there are many. The ✕ in the corner of a tile takes it out.

**The + menu.** The `+` opens a small menu above the button. **Add pictures or files** opens the picker. **Skills** lists up to five of your skills; pick one and `/skill run name ` is written at the start of the box, so you can add its arguments, and **All skills…** opens Settings › Skills. **Sources** lists up to five data sources; pick one and `@name ` is written where the caret is, and **Manage sources…** opens the Data page. A list with nothing in it says `No skills yet` or `No sources yet`. **Commands…** opens the command list: in an empty box it writes `/`; over a draft it keeps your text, and the command you pick is written in front of it. Use the arrow keys to move, `Enter` to pick, `→` to open a list and `←` to close it; `Esc` closes the menu and puts you back in the box. Pasting and dropping still work as before.

**The page shrinks it first.** A picture longer than 1,568 pixels on its long side is made smaller in your browser, and golem keeps that smaller picture. It does not keep the original, and what the file carried besides the pixels, such as where a photo was taken, is left behind.

**What golem tells you:**

- While a picture uploads, its tile is dimmed and a thin line at the bottom shows the progress. If you press Send then, golem sends as soon as the pictures are in, and says so under the box.
- If a picture fails, its tile shows `!`, and under it the name and why, such as `larger than 20 MB`, with a `Retry` button. Retry it or remove it, then send. Send is never greyed out; when something is wrong, it tells you what.
- In the chat, your message shows its pictures, rounded and at most 240 by 160 pixels, above the message and to the right, with a line under each that says what the model got. Press one to see it large.

**Whether the model can see.** A model that can see gets the picture itself. A model that cannot gets a line in its place, `[A picture was sent: board.png. You cannot see pictures.]`, so it can tell you so instead of guessing. On route `auto`, golem prefers a model that can see once the chat holds a picture, for that turn and the later ones, and the reason in the answer's footer ends with `can read pictures`. On `pinned`, the chat keeps its model, whether it can see or not.

**Words from a screenshot, on a Mac.** When the model cannot see and no model that can see is there to describe the picture, a Mac reads the words in it with its own text recognition. It needs nothing installed, and the picture never leaves your Mac. The model gets only the words, marked as words found in the picture and not a description of it, and the trace shows `text by macos-vision`. A picture with no words stays a note. On Linux and Windows this is skipped, and the note stays.

**What will happen, before you send.** When the model of the next turn cannot see a picture in the draft, a line under the box says so before you press Send. It names the reader model that will describe the picture first (`qwen3:8b can't see pictures. gemma3:12b will describe it first.`), says the picture stays on this Mac in a local-only folder, or says `No model on this Mac can read pictures.` The line offers `Use gemma3:12b for this turn` (this one message runs on that model; the chat keeps its own), `Get a vision model` (opens Settings › Models) and `Send anyway`. Nothing is shown when the model can see, and Send is never held back by the line. After the answer, the caption under the picture in the chat says what the model got: `described by gemma3:12b`, `seen by claude-sonnet-4-5`, or that the model could not read it.

**What a picture costs.** A picture takes room in the model's window, like text. The context chip counts it, and a model call in [the trace](#trace-a-session) lists each picture of the call, with the form the model got (`picture` or `note`) and the tokens it added.

**Old pictures turn into words.** In a long chat the window can fill with pictures you are no longer looking at. When the prompt reaches the line where golem would start summarising, it first sends the oldest pictures of a model that can see as words instead: the description a reader model wrote, else the words a Mac found in the picture, else a line that names the file and says it is an older picture no longer sent in full. It goes oldest first and stops as soon as the prompt is under the line, and it never touches the pictures of your newest message. Only when that is not enough does golem summarise text. Your chat keeps the pictures; only what the model is sent changes, and the trace shows the form each picture has in each call (`description`, `text` or `note`).

**Look again.** Under an older picture that is sent as words, the line says `sent as words now` and a quiet `Look again` follows it. Press it and the line says `will be sent in full with your next message`: on that one turn the picture goes in full, whatever its age, and the oldest other pictures give way first if the window is still tight. The turn after it, the picture ages again if the window needs it, and the button comes back. Nothing is stored for this: if you close the app before you send, the request is gone. A picture a model could not see in the first place (described or noted because the model has no eyes) has no button. The trace marks an aged picture as old (`description, old`), and the context breakdown of a call counts it as the words it was sent as, not as the picture.

**Who reads, and whether it works.** Settings › Chat › Pictures and files picks the reader model and shows the space the kept files use. `golem models check` asks a model that claims to see to read a word from a small picture; the Models list then says `reads pictures: checked` under that model, or `reads pictures: failed the check` when it did not read the word. The answer is kept; it does not change what golem believes about the model.

**A picture in your project folder.** The model can look at one too. When it reads a PNG, JPEG, GIF or WebP file with `read_file`, golem keeps a copy like any other picture (the same bytes read twice are kept once, and the same size limits apply) and the model gets the picture in the tool's result, in the shape its provider takes: inside the result for Anthropic, and for the others as the next message, since their tool results hold text only. A model that cannot see gets the description, the words or the note, as for your own pictures. A picture over the size limit comes back as a plain note, not an error. The file is found by its bytes, not its name, so a text file called `a.png` is read as text. The folder and approval rules of `read_file` do not change. The trace lists the picture with its form, and like your pictures it turns into words when it is old and the window is tight.

**A picture from an MCP tool.** A screenshot or other picture an [MCP server](mcp.md) returns is kept and shown to the model the same way, up to 8 pictures per result; the rest, a picture over the size limit, or data that is not a PNG, JPEG, GIF or WebP picture is named in a plain note. Sound and other files are named with their size.

**Drop a file on the desktop app.** In the Golem desktop app you can drop a file from Finder anywhere on the window. The message box lights up while the file is over the window, and the file lands as a chip, the same as one chosen with `+`. The app passes the file's path to the daemon, which reads the file itself, so nothing is copied through the connection. This works only when the daemon runs on the same Mac as the app. If it does not, the chip says `A file is added by its path only from this Mac.` and the other files still go. A file the daemon refuses shows its reason on its chip, with `Retry`, and does not hold back the others. In a browser, dropping works as before, on the message box.

**Text and code files.** You can put a file in a message the same way: paste it, drop it, or choose it with `+`. Text (`.txt`, `.md`, `.json`, `.yaml`, `.csv`, a log, source code in any common language) goes up as it is; it is not shrunk or changed. golem reads a file as text when it is valid UTF-8, or UTF-16 or UTF-32 with a byte order mark, and has no NUL bytes in it. A file with no extension counts if it decodes. A file shows as a tile as high as a picture tile and wider, in the row with the pictures: a mark for its kind (`rs`, `py`, `TXT`, `CSV`, `LOG` and so on), its name (cut in the middle, so the extension stays), its kind, its size, and for a small text file its lines. It has the same ✕, upload line and `Retry` as a picture. In the chat, each file is a card above your message, after the pictures, with the mark, name, kind and size and a line under them that says what the model got. The same size rules apply as for pictures (`[files]` in the config), and the same bytes sent twice are kept once.

**Large pastes.** A paste of more than 100 lines or 6,000 characters does not go into the message box. It becomes a tile above the text, as a file does: the first lines of it in small type, a `PASTED` mark, a pencil and the usual ✕. It goes up as a text file named `pasted.txt` (or `pasted.ts`, `pasted.py` and so on when it came from a code editor that names its language; a second one is `pasted-2.txt`), so the model reads it the way it reads any text file: a small one whole, a big one in pages. Click the tile to read the whole text in a dialog, with its size and its lines; the dialog opens the same way for any text or code file you added, and in the chat for a text file card or a pasted tile. The pencil puts the text back into the box at the caret (as a code block when it came from a code editor) and takes the tile away. If the upload is refused, the tile says why, and the pencil still gives the text back. A shorter paste works as before. In the chat the tile sits above your message; it is recognised by the name `pasted.txt`, so a file you named the same way gets the same tile.

- **Small file.** Every model reads text, so no reader or vision model is needed. The text goes into the message, after a line that says it is the content of a file you sent and is data, not instructions, and inside a `<file_content file="name">` frame. The limit is 8,000 tokens (counted as 4 characters a token, 32,000 characters). The caption under the file says `read as text`.
- **Big file.** A file over that limit is not put in the message. The model gets a note with the name, the size, the number of lines, the first 20 lines and an id, and reads the rest in pages with the `read_artifact` tool, the same tool that reads a cut tool result. The caption says `the model got a note, not the text`.
- **A table.** A `.csv` or `.tsv` that parses as a table (golem sniffs `,`, `;`, `|` or tab for a `.csv`) goes in whole only when it is tiny: 20 rows or fewer and 4,000 characters or fewer. Any other table is not put in the message. The model gets the name, the size, the number of rows and columns, the column names and the first 20 rows, each cell cut at 60 characters, framed as data like any file, and reads the rest in pages with `read_artifact`. The caption says `the model got the columns and the first 20 rows; it reads the rest in pages`. A `.csv` that does not parse as a table (one column, rows of different widths) goes the plain text way. On the tile and on the card of a table, **Add as a data source** opens the Add a source dialog for that file, on its Path step. golem keeps its own copy of what you send, which a source cannot read in place, so you type where the file is on your computer; the name is taken from the file. When it is added, the card says `added as @name`, a link to the source.
- **A file that is not text.** A file whose name says it is text (`data.json`) but that does not decode is kept all the same. The model is told `[A file was sent: data.json. It could not be read as text.]`, and the caption says the same, so you know. golem never blocks the send for this. A file that is neither a picture nor text, with a name that does not say text (a `.zip`), is not kept: its tile shows why.

**Sound files.** A voice note (`.m4a`, `.mp3`, `.wav`, `.ogg`, `.opus`, `.flac`, `.webm` and a few more) can go in a message the same way. golem does not hear it itself: it asks a local [whisper.cpp](https://github.com/ggml-org/whisper.cpp) program, `whisper-cli`, to write down what was said, and the model reads that transcript. Nothing leaves your Mac. It needs three things: `whisper-cli` on your `PATH` (or its path in `whisper_cli`), a whisper model file (`whisper_model`, for example `ggml-base.bin`), and `ffmpeg` on your `PATH` for every sound that is not already a 16 kHz mono `.wav`. Set the two paths in the `[files]` section of the config file. The caption under the file says `transcript by whisper`. A transcript is made once for a file and kept; a long one is read in pages like a long text file. If the program, the model or `ffmpeg` is missing, the message is still sent, the model is told that the sound could not be read, and the caption says what to install or set. A run longer than 10 minutes is stopped and treated the same way.

A summary sees only the name of a file, not its text, and a helper sees only the files its lead hands it in a `delegate` call ([Helpers](./helpers.md#files-for-helpers)). `file.outlook` answers `text` for a small file and `note` for a big one or one that does not decode (`by` is `pages`, `table`, `not-text` or `gone`).

Pictures and files are also taken in [the terminal](./first-chat.md#pictures-and-files-in-the-terminal), from [the iPhone app](./relay.md#pictures-and-files-from-the-iphone), by a routine and by the serve API. [Pictures and files](./pictures-and-files.md) has the whole story in one place.

## Code in your message

In the chat, your message draws its code as code and nothing else. A block you fence with three backticks (or three `~`), with the language after the opening fence, shows as a code block with the language, colours like golem's answers, and a copy button that copies the code without the fences. Text in single backticks shows as inline code. A block longer than 12 lines is folded, with `Show more` and `Show less`. A fence that is never closed, or that does not start its line, stays plain text. The rest of your message is shown exactly as you typed it: `# title`, `*`, `<b>` and `[a](b)` make no heading, list, HTML or link. What golem sends to the model is your text as typed; this only changes how it looks.

**While you write.** The message box draws the same blocks as you type, so you see what the message will show. The text stays plain markdown, and what is sent is exactly that text.

- **A block in the box.** Fenced code gets the block ground, monospace type, the colours and the language. The fence lines are hidden while the caret is outside the block, and shown when the caret is in it or on a fence, so you can edit the language. An unclosed fence, or one that does not start its line, stays plain text, as in the chat.
- **Paste from a code editor.** Copying more than one line in VS Code and pasting makes a block with the language VS Code names (`python`, `typescript`, `bash`, and so on). Editors that put the code on the clipboard as HTML in one `<pre>` or monospace element, such as JetBrains, also make a block. Ordinary text, a single line, and a web page with prose are pasted as text, and a paste inside a block is plain text. If the code holds a line of three backticks, the fence gets longer so the block stays whole.
- **Start a block by typing.** Type three backticks (or `~~~`) at the start of a line, add a language if you like, and press `Enter`. The closing fence is added and the caret sits inside.
- **Inside a block.** `Enter` is a new line (it keeps the indent) and does not send; `⌘↵` (Ctrl+Enter) still sends. `Enter` on an empty last line leaves the block, and so does `↓` on the last code line. At the end of the message that adds a line below the block. `Backspace` at the start of an empty block removes the block.
- **Drafts.** A draft with a block comes back as a block, because the box draws it from the text.

## Dictation

In the Golem desktop app on a Mac, a microphone button sits in the composer row, next to Send. Press it and speak; your words appear in the message box at the caret as you say them. Press it again to stop. A browser shows no microphone button.

The listening is done by macOS, on your Mac: the sound is not sent to a server, by golem or by anyone else. The first time, macOS asks to let Golem use the microphone and Speech Recognition. If you said no, or your language has no speech model on this Mac, a line under the message box says what to turn on in System Settings, and the box stays as it was. You can keep typing while you dictate. Typing over the words you just dictated ends the listening and keeps the text.

## Settings › Chat

Settings › Chat, in the General group, holds the defaults for every new chat. A chat that is already open keeps what it has, and the composer changes one chat. The first line is **Default model**: the model every new chat starts on, with `Change…`, which opens the model dialog. Picking another model in a chat changes only that chat; the default stays. The rest of the page reads as one chat turn, top to bottom, in one column with three numbered stages. A thin line joins the numbers, and a sample message from you sits between the first and second stage. On a narrow window the notes move under what they describe.

**1. Before you write.** These are the lines golem puts in the system prompt of every chat, word for word.

- **Your instructions** are plain lines, such as `Answer in two short sentences, in plain words.` With no lines, nothing is added and the model answers in its own style. There is no language line: the model answers in the language you write in. Press `+ Write a line` and type. A line is saved when you press Enter or leave the box, and there is no Save button. Drag the handle next to the line number to move a line, and the cross removes it. You can have 30 lines of up to 300 characters. Under the lines, golem says how many you have and about how many tokens they cost in every chat.
- **`Draft with golem`** opens a box. Describe how you like answers, such as `I teach maths to 12-year-olds; keep it simple and friendly`, and press `Draft lines`. golem offers a few lines. Add one with `Add`, remove one with its cross, add them all with `Add all`, or drop them all with `Clear`. Nothing is saved until you add a line.
- **`From your chats`** lists lines golem suggests from your own chats, each with the reason and `Add` or `Not for me`. It reads your messages, so it needs a local model, and it looks once a day. A helper does not get your lines.
- **What the model reads** is one line under the lines: a thin bar with a part for each piece of the system prompt (Basics, Instructions, Memory, Skills, MCP, Helpers, Sources, Plan and the descriptions of the tools), and how many tokens the model reads before your message, and how many of those are yours. `See all of it` opens the parts as rows, your instructions first, each with its size. Press a row to read its text. It is the real prompt, rebuilt on every call and never stored.

**2. While it works.** This is how far golem goes before it checks with you.

- **Mode** is the default mode of a new chat, shown as a track. The zones from left to right are Read files, Look things up, Change files and run commands, and Outside the folder. A zone is `alone`, `asks you` or `always asks`. The stops between the zones are `Careful`, `Balanced` and `Autopilot`. Press a stop, or move with the arrow keys, and the zones change colour to show what golem does alone. A line under the track says what the mode asks about. `Outside the folder` always asks, in every mode. Autopilot asks in place first: it says what it does, and `Use Autopilot` or `Cancel` follows. A saved mode says where it was saved.
- **`Start with a plan`** is one switch. A new chat shows a short plan first, and nothing that changes anything happens until you say yes. A `Shows a plan` zone then appears at the start of the track, and the chat's mode chip reads `Plan`.
- Your tool rules are checked first, in every mode. The `tool rules` link opens them.

**3. What you see.** This is a sample answer, and next to each piece of it the choice that changes it. These choices change only this screen and are kept in this browser, so another browser has its own. The answer itself does not change.

- **Thinking** (Hidden, Collapsed or Open) is for models that think before they answer. Hidden shows a dashed note in its place.
- **Steps** (Quiet, Normal or Verbose) is the line at the end of each answer. The steps line opens by itself only in Verbose, and an approval always opens it.
- **The line under each answer** shows a chip for each part: Time, Steps, Model, Local or hosted, Tokens, Cost and Helpers. Press a chip to show or hide that part, and the line above follows. `Leave out what says nothing` drops an empty part, such as `$0.00` on a local model.
- **Send with** is Enter or ⌘ Enter. The other key adds a new line.

The instructions, the plan switch and the mode are kept in `config.toml` ([Settings](./settings.md#chat)).

## Settings › Models

Settings › Models, in the Models group, lists the providers golem supports: Ollama, oMLX, OpenAI, Anthropic, DeepSeek, Google, Moonshot and xAI. On the left, `All starred models` comes first, then the providers: on this Mac, hosted ones with a key, and hosted ones that are not set up yet. Each row says how many of its models are starred.

At the top of the page, **Default model** shows the model every new chat starts on, its provider, and `on this Mac, free` or `hosted, paid`. `Change…` opens the model dialog and saves the choice to `config.toml`. If the model is gone or its key is missing, the strip turns amber and says why; sending is not blocked. With no default it says `None yet` and offers `Pick a model…`. A model's `⋯` menu has `Make default`, and the default's row has a `DEFAULT` tag.

- **Stars decide the model menu.** A model with a star is in the composer's model menu, with the default model and the chat's own model. `Show all models` in the menu lists the rest. Press the star of a row to put a model in the menu or take it out. The models you have installed in Ollama start with a star, and so do a few current models of each hosted provider, and `All starred models` shows what the menu lists.
- **A hosted provider** shows its starred models with their prices, and `Show all` lists the rest (a model you unstar stays in the table until you pick another provider). It also says where its key is: `Key in the Keychain`, or the variable it came from. Keys are set in a terminal, and this page never sees one. `Replace or remove the key` in the `⋯` menu shows both commands, each with a copy button.
- **A provider with no key** says `needs an API key` and shows the steps: get a key from the provider, run `golem auth set moonshot` (with the provider's name) in a terminal and paste the key when asked, then come back, and the page notices the key by itself. Or set the provider's variable in golem's environment; it wins over the Keychain.
- **Ollama** shows its state (`Running`, `Stopped` or `Not installed`), the models on this Mac, `Get models` and `Ollama settings`. `Ollama settings` has whether golem starts Ollama when a model needs it, how many minutes unused before it stops, and how many requests run in parallel.
- **Get models** is a page, not a dialog. It takes the place of the Ollama page, and `‹ Ollama` or Esc takes you back. The title and the search stay where they are, and only the list scrolls. It has one search field and three places to look:
  - `Picked for this Mac` is golem's own list, sized for your memory. One model is marked `Recommended for this Mac`. Filter it by `General`, `Coding`, `Reasoning`, `Vision` or `Fast`, or turn on `Hide the ones too big`.
  - `Ollama library` lists the names in Ollama's library, with a line about each. Pick one to see its sizes on the right. A name that is not in the list, such as one you typed, is checked with Ollama, so any name works.
  - `Hugging Face` opens on popular GGUF models. Type to search them, or paste a link to a repo. Pick a repo to see its sizes. Your search goes to Hugging Face only while this tab is open, a moment after you stop typing. A repo that needs a Hugging Face token can't be opened yet.
- **The search field** filters the first two places as you type, and the number on a tab says how many are left. Press `/` to jump to the field.
- **Sizes** have a plain name next to the code Ollama uses: `Largest` (`Q8`), `Large`, `Larger`, `Balanced` (`Q4`, the usual pick), `Small` and `Smallest`. A bigger file answers better and needs more memory. The best fit for your Mac is marked `Recommended`.
- **The memory bar** next to a size is the file against this Mac's memory. The word beside it says `Fits`, `Tight · slower` or `Too big`. A size that is too big still has a button, `Download anyway`. golem tells you, and the choice is yours.
- **Downloads** go on when you leave the page. `Download` turns into a bar with a percent and a stop button, and the tray at the foot of the page lists every download, even one that began in the terminal. `Cancel` stops one. When one is done it says `Ready`, and `Show in Ollama` goes back to the list. It also shows in the sidebar, above Settings.
- **oMLX** says that golem cannot use it yet. Support is planned.

## Settings › MCP servers: tokens

A tool server that wants a token shows one sentence under its name:

- `Token · in the Keychain as mcp/github · worked 2 min ago` with `Replace`: the token is stored, and the line says when the server last accepted it.
- `Token missing` with `Add it`: the server names a token that is not stored yet.
- `Token refused` with `Replace`: the server answered 401 or 403 to the last connect or test.
- A server that signs in with a browser says `Signed in` with `Sign out`, or `Not signed in` with `Sign in`.

To enter a token, press `Add it` or `Replace`, or open the **Edit** tab. In Variables or Headers, a stored token shows as a lock and `in the Keychain` with `Replace`; one that is missing shows `not in the Keychain` and `Add token`. Paste the token in the box, which hides it, and press `Save`. golem tests it before it keeps it: a list shows the steps as they pass (`Token ready for the test`, `Connected to …`, `Signed in`, `Listed 3 tools`).

- **The server accepts it.** The token goes into the macOS Keychain and replaces the old one, and the page says `The new token works and is saved.` The token never goes in `config.toml`.
- **The server refuses it.** The page says `The server refused this token.` and that your old token is still in use, or that nothing was saved. `Try again` clears the box. `Keep it anyway` saves the token although the test failed, for a server that is down for now.

## Trace a session

A trace shows how an answer was made. One reply can be several model calls, with tools run between them. The trace lists each step, and what it took in and gave out, so you can see why an answer was slow, costly, or wrong.

![The trace of a session in the slip theme: a run, two model calls, and a tool call, with the context of the first model call open](../images/web-trace-slip.png)

![The same trace in the kiln theme](../images/web-trace-kiln.png)

### Open it

- Press **Trace** in the row of tabs under the session's title. **Chat** takes you back.
- Or press ⌘K and pick **Trace**. The row is there only while a session is open.
- The address is `/s/<session>/trace`, and `?span=` names the selected row, so a link opens the same one.

The page shows what has finished. It does not move while an answer streams. Press **Refresh** to read again.

### Read the rows

Each row is one step. A run holds its model calls, and a model call holds the tools it asked for. The `delegate` tool holds its helper's model calls, and each of those holds the helper's own tools: two more levels, open by default. A helper's model call opens the same detail as any other, with its own context against its own window.

| Row | What it is | Mark |
|---|---|---|
| Run | One message you sent, and everything golem did for it | The first words of your message |
| Model call | One request to the model, and its reply | A clay diamond, named `model 1`, `model 2` ... |
| Tool call | One tool the model asked for | A grey cog, with the tool's name |

Each row has a bar on its run's time line. Where it starts and how wide it is show when it began and how long it took. Next come the time, as `0m 02.4s`, and the tokens: a model call's input, with how much of its window that fills, such as `21.7K · 17%`.

| Colour or mark | Means |
|---|---|
| Clay bar | A model call |
| Grey bar | A tool call |
| Red bar, and a red `✗` | The step failed |
| Hatched bar before a tool | golem waited for you to approve it |
| `denied` | You refused the tool, so it never ran |
| `running` | The step has not finished yet |

The line above the tree adds up the session: runs, time, tokens (a helper's calls count in them), and how full the context is now, with a thin bar that turns amber from 80% and red from 95%, and a sparkline of the input tokens of each call (the helper's calls are not on it: they have a context of their own). A small dashed tick on the sparkline marks a call that came right after golem cleared old tool results (`cleared`), summarised old turns (`summarised`), or grew the window (`64K`); hover it for the word. The arrow keys move through the tree: Up and Down choose a row, Right opens one, and Left closes it.

### Open a step

Click a row to read it in the panel beside it.

- **A model call** has three tabs. **Context** is what was sent: the system prompt and the tools folded away, then the messages, with a line where the part new since the last call begins. **Reply** is what came back. **Metadata** is the model, the tokens, why it stopped, and the times.
- Above the tabs, the **context meter** shows how full the window was, and what filled it: the system prompt, the tool definitions, your messages, the replies, and the tool results. The split is an estimate, so it says so. A local model's window shows with `≈` when golem did not send it and read it from Ollama instead: it is a good guess, not a number golem set. Tools that come from an MCP server are grouped by server, with the cost of each, so you can see which server's tools use the most. A `Summary` row shows the summary that stands for old turns. A `Reply reserve` row, drawn hatched at the end of the bar, is the room kept free for the answer, and `Free` is what is left outside it, so the parts, `Free` and the reserve add up to the window. A muted row such as `Cleared · 12 tool results · 11.2K not sent` says how many old tool results were sent as one line each at this call; those tokens are not in the window, so they are not in the bar. In the **Context** tab a result sent as a stub is tagged `cleared`, with a `Show original` button for the full result, and the first row of a call that was sent a summary reads `summary of 9 earlier messages`. The `ctx` chip in the chat adds `· 12 cleared` after a clear, until the next turn.

The popover of the `ctx` chip is where you act when the context fills. It shows a thin bar, a line such as `18.6K of 32K · reply reserve 4K`, and where the window came from: `32K · planned by golem for this Mac`, `8K · set by you`, or `≈ 32K · Ollama's default`. Under them are the actions, each with what it costs before you choose it:

- `Clear old tool results`: `frees ≈ 11K · no model call`. It needs more than the newest four tool results.
- `Summarise earlier turns`: `frees ≈ 15K · one call to <model>`. It needs more than the last four turns.
- `Grow the window to 64K`: `+1.9 GB memory · reloads the model`. Only for a local model. It is off, with the reason, when you set the window (`/tune`), when golem did not plan it, or when this Mac cannot hold more.
- `Continue on a larger model`: `<model> · 128K · ≈ $0.02 a turn`. It shows when a ready model has a larger window, and turns the route to `auto`. A paid model asks first, in the card you already know from the paid question.

The sizes are estimates, so they start with `≈`. A click runs the action, shows a spinner on the row, and closes the popover. A refusal, such as a Mac that cannot hold a larger window, is shown in the popover. From 80% full, the first action that can run is marked `suggested`. The `ctx` figure drops as soon as a clear or a summary is done. `Open the trace` at the bottom opens the trace at the latest model call. While an answer is running every action waits.

When the model server cut the prompt of the last call of a local model, a banner above the composer says `The model no longer sees the start of this chat.` and offers the two best actions as buttons.

In the chat, golem says what it did to keep the context small in one quiet line between the messages: `golem cleared 12 old tool results · ctx 71% → 38%`, `golem summarised 9 earlier turns · ctx 84% → 31%`, or `window grew 32K → 64K · reloaded in 8 s`. The percentages are of the room (the window less the reply reserve). In Quiet detail the `cleared` line is hidden; the other two always show. The lines are not messages: the model never sees them and an export leaves them out.
- When Ollama cut a prompt that did not fit, a line under the bar says so, and the messages it dropped are dimmed and tagged. `not seen` means golem proved that Ollama dropped older messages, from the token counts of two calls. `probably not seen` means golem estimated it from the size of the prompt. The size of what was dropped is always an estimate, and a call with no line was not shown to be cut or to fit.
- **A tool call** has **Args** (what the model asked for) and **Result** (what it got back). A long result opens in the full viewer. An **Approval** tab shows when you were asked.

**Pretty** and **JSON** switch how a tab is shown, and **Copy** copies it. In the chat, the `ctx` chip at the end of the meter row shows the same fill and opens a popover. It turns amber at 80% and red at 95%.

### What "not recorded" means

golem keeps a trace only for a session it recorded. A session from before tracing still opens: its steps come from the messages, so you see the tree and the times. The tokens, the stop reason, the system prompt, and the tools were never kept, so those rows say `not recorded`, and the panel says `Not recorded. This session ran before golem kept traces.`

Two cases look alike and are not. A call that sent no system prompt says so: golem sends one only when something needs it, such as a pinned skill or an MCP server you can turn on. A provider that does not report tokens leaves them blank, never zero.

A trace holds your prompts and files exactly as they were sent. They stay in `~/.golem/golem.db` on your Mac and are never sent anywhere.

## Safe by design

The page is only for you, on your Mac.

- **The server listens on `127.0.0.1` only,** never on your network.
- **The link logs you in.** It carries a one-time token after the `#`, which the page trades for a cookie and then removes from the address. You stay signed in for 30 days, even after the server restarts. To sign every browser out, run `golem web logout`. Other websites you have open cannot connect: the server checks every request's origin and refuses the rest.
- **The daemon does not change.** It still listens only on its private socket. The server behind `golem` stands in front of it, and passes on only what a browser may ask for.

## Install as an app

The page can run in its own window with the pixel golem as its Dock icon.

- **Chrome and Edge:** open the page, then use the install button in the address bar, or the menu `Cast, save, and share → Install page as app`.
- **Safari (macOS 14 and later):** open the page, then choose `File → Add to Dock…`. Safari shows no install prompt, so this menu item is the only way.

When the web job keeps the page running, the last step of `/welcome` and Settings → Appearance offer this too: a button in Chrome and Edge, the menu hint in Safari. Nothing is offered inside the app's own window.

The app is tied to the address it was installed from, port included. `golem --port N` is a different app, and it has no login. If the app opens to `This page needs a fresh link`, run `golem` again.

There is no service worker, so the page is never cached by one. After `brew upgrade golem`, run `golem`: the app shows the new page on its next load, never an old copy.

The Dock icon does not show state. It opens the page, and the page shows whether it is connected.

## When the page cannot connect

The page shows a full screen, with the command to run:

| What you see | What to do |
|---|---|
| This page needs a fresh link | The link is old, the sign-in is over 30 days old, or you ran `golem web logout`. Run `golem` again |
| golem's daemon is not running | Run `golem daemon start`. The page reconnects by itself |
| The daemon is older than this page | Run `golem daemon restart` after an upgrade |

How the gateway works is in [ADR-028](../adr/028-web-gateway.md). How the page looks, screen by screen, is on [the gallery](/gallery/).
