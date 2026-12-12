---
title: Checking pictures by hand
description: Four scenarios that run the picture path against a real local vision model, each with its settings, chat setup, model, prompt, what to expect, and what to check.
---

The end-to-end test (`packages/web/e2e/composer-pictures.spec.ts`) proves the path with a fake model: the picture reaches the call as base64 and the answer shows. It cannot say whether a real model reads the picture, so run these four scenarios by hand. Each one is independent.

The models named here are examples. Any local model that can see works as the vision model, such as `gemma3:12b` in Ollama or a vision model in oMLX. Any installed model that cannot see works as the other one, such as `qwen3:8b`. Check that the vision model fits in memory first (the model dialog shows `fits`), and do not start a model that does not.

## Before you start

1. In Settings › Models, check that the vision model is installed and its row shows the `vision` category. Check that a second model, one that cannot see, is installed.
2. Make a screenshot with text you can check, for example a terminal window with `ls` output of a folder with exactly `alpha.txt`, `beta.txt`, and `gamma.txt`. Save it as `files.png`. Any size works; a large one is shrunk by the page.
3. Run `golem` and open the page. In `~/.golem/config.toml` the chat model is `default_model = "ollama/gemma3:12b"` for scenarios A and D, and the route is the one named in each scenario.

## A. A vision model answers about a screenshot

| | |
|---|---|
| Settings | Settings › Chat › how a new chat picks its model: `Pinned` |
| Chat setup | A new chat. Folder: any. Model chip: `gemma3:12b`. Route chip: `pinned`. Mode: any |
| Model | `gemma3:12b` (example), because it can see |
| Prompt | Paste or drop `files.png`, then send: `List the file names in this screenshot.` |

Expected:

- A chip with `files.png` and its size shows above the text, then the message sends.
- Your message in the chat shows the picture, and pressing it opens it large.
- The answer names `alpha.txt`, `beta.txt`, and `gamma.txt`. A small model may miss a name or invent one; that is the model, not golem.

Checks:

- [ ] The chip showed progress or a size, never an error.
- [ ] The picture shows in your message, and the large view opens and closes.
- [ ] The answer is about the screenshot and not a guess.

## B. A model that cannot see gets a note and says so

| | |
|---|---|
| Settings | none |
| Chat setup | A new chat. Model chip: `qwen3:8b` (example, a model that cannot see). Route chip: `pinned` |
| Model | `qwen3:8b`, because it cannot see |
| Prompt | Add `files.png`, then send: `What is in this picture?` |

Expected:

- The message sends, and the picture shows in your message.
- The answer says it cannot see the picture, or that it got a note about `files.png`. It does not describe a screenshot.

Checks:

- [ ] The chat did not stop or ask to switch models. golem informs, it does not refuse.
- [ ] The answer does not make up what is in the picture.
- [ ] See scenario D: the trace lists the picture as `note`, with a few tokens.

## C. Route auto moves the turn to the vision model

| | |
|---|---|
| Settings | Settings › Chat: `Auto` as how a new chat picks its model. Both models installed |
| Chat setup | A new chat. Route chip: `auto`. The model chip reads `auto · qwen3:8b` or whichever model is first on the local rung |
| Model | `auto` picks `gemma3:12b` (example) for the turn |
| Prompt | Add `files.png`, then send: `List the file names in this screenshot.` |

Expected:

- The answer reads the screenshot, as in scenario A.
- The footer of the answer starts with the model that ran it, `gemma3:12b`, and its reason ends with `can read pictures`. The trace's `Route` block says `Route: auto` with the same reason.
- Later turns of the same chat, even with no new picture, keep preferring a model that can see, because the chat holds a picture. A new chat does not.

Checks:

- [ ] The footer names the vision model and says `can read pictures`.
- [ ] The chat's own model did not change.
- [ ] If you have no vision model installed, the turn still runs in note form on the model you have, and scenario B's answer is what you see.

## D. The trace lists the picture with its tokens

| | |
|---|---|
| Settings | none |
| Chat setup | The chat of scenario A (and, to compare, the chat of scenario B) |
| Model | the same as in those scenarios |
| Prompt | none. Open the trace of the session and pick its model call, as [Trace a session](../guide/web.md#trace-a-session) says |

Expected:

- In scenario A, the model call has a section headed `1 picture or file`, then the tokens of the picture, such as `1 picture or file · 1.2K tokens`. Its row has a small picture of `files.png`, its name, the word `picture`, and a count such as `1,180 tokens`. The context panel says `Picture. Sent as a picture.` under the name.
- In scenario B, the row says `note` and a few tokens, and the context panel says `Picture. Sent as a note: the model cannot see it.`
- The context chip counts the picture: it is higher after the turn than the same chat without the picture.

Checks:

- [ ] The row names the right file and shows the form the model got.
- [ ] The tokens are not zero, and a larger picture shows more tokens than a small one.

## Reset

Delete the test chats from the sessions panel. Nothing else was changed in `config.toml`. If you set `default_model` for this, put back the one you had.
