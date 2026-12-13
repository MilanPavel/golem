---
title: Pictures and files
description: Give golem a picture or a file from the web UI, the terminal, the desktop app, a routine or your own app, and what the model gets, whether it can see or not.
---

# Pictures and files

You can give golem a picture or a file the way you give it a question. This page is the whole story in one place: what you can give, where, what the model gets, and the limits. Each client has its own page for the details.

## What you can give

| What | What the model gets |
|---|---|
| A picture (PNG, JPEG, GIF, WebP) | The picture, if the model can see. If it cannot, a description, the words found in the picture, or a note ([below](#when-the-model-cannot-see)). |
| A text file, or code | The text, if it is small. A big one comes as a note and the model reads it in pages. |
| A table (`.csv`, `.tsv`) | The column names and the first 20 rows. The model reads the rest in pages. |
| A large paste | The same as a text file named `pasted.txt`. |
| A sound file (a voice note) | A transcript, when whisper.cpp is set up on your Mac. Without it, a note that says so. See [Sound files](./web.md#pictures). |
| Any other file | Not taken. The tile or the line says why. |

golem tells a picture from a file by its first bytes, not by its name, so a text file called `a.png` is read as text. The same bytes sent twice are kept once.

Not yet: PDF files. You can also speak a message in the Mac app: see [Dictation](./web.md#dictation).

## Where you give it

| Where | How |
|---|---|
| Web UI | Paste, drop, or `+` then **Add pictures or files** (`⌘U`). See [Pictures in the web UI](./web.md#pictures). |
| Terminal | A token such as `[shot.png]`, a pasted path, `@path`, or a picture from the clipboard. See [Pictures and files in the terminal](./first-chat.md#pictures-and-files-in-the-terminal). |
| Desktop app | Drop a file from Finder on the window. See [Drop a file on the desktop app](./web.md#pictures). |
| iPhone | `+` in the message box: take a photo, pick from the photo library, or choose a file. See [Pictures and files from the iPhone](./relay.md#pictures-and-files-from-the-iphone). The transcript shows them too: [Pictures on the phone](./relay.md#pictures-on-the-phone). |
| Routine | `files = [...]`, up to 20 paths. See [Routines](./routines.md). |
| Your app | `image_url` parts in the chat API, and `pictures` when you start a workflow run. See [the Serve API](../api/serve.md#pictures). |

## What the model reads and does

- **Small text goes in whole.** A text file of up to about 8,000 tokens goes into the message, inside a frame that says it is the content of a file and is data, not instructions.
- **Big text is read in pages.** The model gets the name, the size, the number of lines, the first 20 lines and an id. It reads the rest with the `read_artifact` tool.
- **A table keeps its shape.** The model gets the column names and the first 20 rows. In the web UI, **Add as a data source** on a table opens the Add a source dialog for that file ([Data](./data.md)).
- **The model can look at a picture on disk.** `read_file` returns a PNG, JPEG, GIF or WebP file as a picture, and a picture from an [MCP tool](./mcp.md#pictures-from-a-tool) is kept the same way.
- **Helpers get files too.** A lead hands a helper files by id in a `delegate` call, and a helper hands files back in its answer. See [Files for helpers](./helpers.md#files-for-helpers).
- **A picture takes room.** It counts against the model's window like text. In a long chat, old pictures turn into words first, and **Look again** under one sends it in full on your next message. See [the web UI](./web.md#pictures).

## When the model cannot see

golem informs you and never blocks. If the model of the next turn cannot see a picture, a line under the message box says so before you send, and Send still works.

- **A reader describes it.** The reader is a model that can see, picked in Settings › Chat › Pictures and files (`reader` in `[routing.roles]`, `"auto"` by default). It describes the picture, and the chat model gets the description. In a local-only folder, only a local reader is used.
- **On a Mac, the words are read.** With no reader, a Mac reads the words in the picture with its own text recognition. Nothing leaves the Mac.
- **Otherwise, a note.** The model gets `[A picture was sent: board.png. You cannot see pictures.]`, so it can tell you instead of guessing.

The caption under each picture in the chat says what the model got, such as `described by gemma3:12b` or `seen by claude-sonnet-4-5`. The trace shows the form each picture had in each call.

## Limits

The limits are the `[files]` settings ([Settings](./settings.md#files)): 20 MB a file, 10 files a message, 50 million pixels a picture, and 2 GB in all. In the web UI a picture longer than 1,568 pixels on its long side is shrunk in the browser first. A refused file shows its reason, and the rest of the message still goes. Large files over the relay have their own limits and can resume after a drop; see [Large files](./relay.md#large-files).

## Where the files stay

golem keeps its own copy of what you send in `<home>/files`, on your Mac. A trace holds your pictures and files as they were sent, and none of it goes anywhere else. In serve mode the files of a user go away with their session, or with `DELETE /v1/users/:user`.

## Try it by hand

[Looking at a page by hand](../contributing/look-at-the-page.md) and [Checking pictures by hand](../contributing/pictures-by-hand.md) are scenarios you can run against a real model, with the settings, the prompt and what to check.
