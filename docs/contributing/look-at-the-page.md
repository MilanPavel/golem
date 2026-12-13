---
title: Looking at a page by hand
description: Three scenarios where golem changes a web page, takes a screenshot of it, sees what is wrong, and fixes it, each with its settings, chat setup, model, prompt, what to expect, and what to check.
---

A model that can see can fix a page by looking at it, not only by reading its CSS. These three scenarios run that loop against a real model. Two need a model that can see (A and B) and one needs a model that cannot (C). Each one is independent.

The models named here are examples. Any local or paid model that can see works as the vision model, such as `gemma3:12b` in Ollama. Any installed model that cannot see works as the other one, such as `qwen3:8b`. Check that the vision model fits in memory first (the model dialog shows `fits`), and do not start a model that does not.

## Before you start

Make a folder and a page with two bugs you can see at once. The title is white on white, and the button is wider than its card:

```bash
mkdir -p ~/golem-look-page && cd ~/golem-look-page
cat > index.html <<'HTML'
<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Plans</title>
<style>
  body { font-family: sans-serif; background: #ffffff; padding: 24px; }
  .card { width: 240px; padding: 16px; border: 1px solid #999; border-radius: 8px; }
  .card h2 { color: #ffffff; margin: 0 0 8px; }
  .card p { margin: 0 0 12px; color: #333; }
  .card button { width: 340px; padding: 10px; background: #2255cc; color: #fff; border: 0; border-radius: 6px; }
</style>
</head>
<body>
  <div class="card">
    <h2>Starter plan</h2>
    <p>Five projects, one person.</p>
    <button>Choose the starter plan</button>
  </div>
</body>
</html>
HTML
cp index.html index.broken.html
```

Then:

1. In a second terminal, in the same folder, serve it with `python3 -m http.server 8000`. The page is at `http://localhost:8000/index.html`. Stop it with Ctrl-C when you are done.
2. Run `golem` in `~/golem-look-page` and open the page.
3. For scenarios A and C, add a browser server that can take a screenshot. golem's list has Playwright: type `/mcp add playwright` in a chat, or run `golem mcp add --catalog playwright`. It runs `npx -y @playwright/mcp@latest`, so it needs Node. On its first run it downloads a browser, so the first call can be slow and can time out; try again. See [MCP servers](../guide/mcp.md#add-a-server).
4. MCP tools ask before they run, so you are asked to allow each new tool. Allow them.

## A. A screenshot through a browser tool, then a fix

| | |
|---|---|
| Settings | Playwright added as above. Settings › Tool rules: mode `Balanced` |
| Chat setup | A new chat in `~/golem-look-page`. Model chip: `gemma3:12b`. Route chip: `pinned` |
| Model | `gemma3:12b` (example), because it can see |
| Prompt | `The page at http://localhost:8000/index.html is served from this folder. Open it in the browser tool and take a screenshot. Say what looks wrong. Fix it in index.html, reload, take a second screenshot, and tell me whether it is fixed.` |

Expected:

- golem asks to allow the browser tools, opens the page, and takes a screenshot.
- The answer names both bugs: the title you cannot read (white on white) and the button that sticks out of the card.
- golem edits `index.html` (an approval with the diff comes first), reloads, and takes a second screenshot. It says the title shows and the button fits.
- A small model may miss one bug, or say it fixed something it did not. That is the model; the second screenshot is how you tell.

Checks:

- [ ] A screenshot step ran, and its output holds a line that starts `[picture` and names a PNG or JPEG.
- [ ] The context chip is higher after the screenshot than before it.
- [ ] The answer describes this page, not a page in general.
- [ ] Open `http://localhost:8000/index.html` yourself: the title is readable and the button is inside the card.
- [ ] The second screenshot is not the same as the first. In [the trace](../guide/web.md#trace-a-session), the model calls after each screenshot list a picture.

A fix loop can hold many screenshots. When the window fills, golem sends the oldest ones as words and keeps the newest in full. Under an old picture, **Look again** sends it in full once. See [Pictures](../guide/web.md).

## B. The same without a browser server

| | |
|---|---|
| Settings | none. The browser server may stay on, but the prompt does not use it |
| Chat setup | Restore the broken page first: `cp index.broken.html index.html`. A new chat in `~/golem-look-page`. Model chip: `gemma3:12b`. Route chip: `pinned` |
| Model | `gemma3:12b` (example) |
| Prompt | `shot.png in this folder is a screenshot of index.html. Read it with read_file, say what looks wrong, and fix index.html. I will make a new shot.png and tell you when it is ready.` |

Make the screenshot in your own terminal, not in golem. On a Mac with Chrome:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --window-size=800,500 \
  --screenshot="$HOME/golem-look-page/shot.png" \
  "file://$HOME/golem-look-page/index.html"
```

Do this before you send the prompt. When golem has fixed the page, run the same command again, then write `The new shot.png is ready.` and golem reads it.

Expected:

- golem calls `read_file` on `shot.png`. The step says `Read the picture shot.png (image/png, …)` and the model sees the picture. A file is a picture by its bytes, not its name.
- The answer names the two bugs and edits `index.html`.
- After your second message, it reads `shot.png` again. The bytes differ, so it is a new picture, and it says whether the fix worked.

Checks:

- [ ] The `read_file` step says `Read the picture shot.png`, not lines of text.
- [ ] The context chip counts the picture.
- [ ] The second `shot.png` shows a readable title and a button inside the card.
- [ ] golem did not ask you to switch models or refuse to read the file.

The model may offer to take the screenshot itself with `shell`. The shell runs under a sandbox with no network, and the sandbox may stop a browser from starting. If the step says `blocked by the sandbox`, make the file yourself as above. Either way the picture must be inside the project folder, because `read_file` cannot leave it.

## C. A model that cannot see

| | |
|---|---|
| Settings | Playwright added. Settings › Chat › Pictures and files: a reader model, or none |
| Chat setup | Restore the page: `cp index.broken.html index.html`. A new chat in `~/golem-look-page`. Model chip: `qwen3:8b`. Route chip: `pinned` |
| Model | `qwen3:8b` (example), because it cannot see |
| Prompt | The same as in A |

Expected:

- The screenshot is taken and the turn goes on. golem never stops a tool because the model cannot see.
- The model gets the picture as words in its place: a description if a model that can see is installed and picked as the reader, else the words a Mac finds in the screenshot (on a Mac), else a note that a picture exists. The answer says what it got.
- With only the words, such as `Starter plan` and the button label, the model can read the page but cannot tell that the title is white or that the button sticks out. It may fix nothing, or guess from the CSS. That is the point: you see what a text model gets from a picture.

Checks:

- [ ] The screenshot step ran, and the chat did not stop or ask to switch models.
- [ ] The answer does not claim to see the colours or the layout, unless a description gave them.
- [ ] The model call in the trace lists the picture as `description`, `text` or `note`, not `picture`.

## Reset

Stop `python3 -m http.server`, and delete the test chats from the sessions panel. Remove the browser server if you do not want it: `golem mcp remove playwright`. Delete `~/golem-look-page` when you are done.
