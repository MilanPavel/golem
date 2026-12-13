import { expect, test } from "./fixtures.ts";
import { answers, composer, railConnected, startStack, youSaid } from "./stack.ts";

// A 2 × 1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8AAQgAL/AL+XdyCPwAAAABJRU5ErkJggg==", "base64");

test("a picture picked in the composer uploads, shows as a tile, and goes with the message", async ({ page, rig }) => {
  const stack = await startStack(rig);
  await page.goto(stack.gateway.url);
  await expect(railConnected(page)).toBeVisible();

  await page.getByLabel("Choose pictures").setInputFiles({ name: "board.png", mimeType: "image/png", buffer: PNG });
  const tile = page.getByRole("list", { name: "Pictures and files" }).getByRole("listitem", { name: "board.png" });
  await expect(tile).toBeVisible();
  // Shrunk and re-encoded in the browser, then uploaded: the tooltip has its size, and no progress line is left.
  await expect(tile).toHaveAttribute("title", /2 × 1/);
  await expect(tile.getByRole("progressbar")).toHaveCount(0);

  // Send is never disabled, and the row stays one line with the + button in it.
  const send = page.getByRole("button", { name: "Send" });
  await expect(send).toBeEnabled();
  const row = await page.locator("[data-composer-bar]").boundingBox();
  expect(row?.height ?? 0).toBeLessThanOrEqual(40);

  await composer(page).fill("what is in this picture?");
  await send.click();
  await page.waitForURL(/\/s\/[^/]+$/);
  await expect(youSaid(page)).toContainText("what is in this picture?");
});

test("a picture goes to a model that can see it, as base64 in the call, and the answer shows under the picture", async ({ page, rig }) => {
  const NAME = "gemma3:12b";
  const stack = await startStack(rig, { ollama: { installed: [NAME], chatModel: NAME, vision: true, answer: "A small board with two squares." } });
  // The model is known to see once it has been listed.
  await stack.second.client.listModels();
  await page.goto(stack.gateway.url);
  await expect(railConnected(page)).toBeVisible();

  await page.getByLabel("Choose pictures").setInputFiles({ name: "board.png", mimeType: "image/png", buffer: PNG });
  await expect(page.getByRole("list", { name: "Pictures and files" }).getByRole("listitem", { name: "board.png" })).toHaveAttribute("title", /2 × 1/);
  await composer(page).fill("what is in this picture?");
  await page.getByRole("button", { name: "Send" }).click();
  await page.waitForURL(/\/s\/[^/]+$/);

  // The answer shows, and the user's row holds the picture.
  await expect(answers(page)).toContainText("A small board with two squares.");
  await expect(youSaid(page)).toContainText("what is in this picture?");
  await expect(youSaid(page).getByRole("img", { name: "board.png" })).toBeVisible();

  // The call that reached the model holds the picture in Ollama's shape: base64 in the message's `images`.
  const chats = stack.ollama?.chats ?? [];
  const messages = chats.flatMap((body) => (Array.isArray(body["messages"]) ? (body["messages"] as Array<Record<string, unknown>>) : []));
  const user = messages.find((message) => message["role"] === "user" && Array.isArray(message["images"]));
  expect(user).toBeDefined();
  const images = user?.["images"] as unknown[];
  expect(images).toHaveLength(1);
  expect(typeof images[0]).toBe("string");
  const bytes = Buffer.from(images[0] as string, "base64");
  // A small PNG stays a PNG when the page shrinks it; anything else is a JPEG.
  const isPng = bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const isJpeg = bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  expect(isPng || isJpeg).toBe(true);
  // The model saw the picture itself, not the note a model that cannot see gets.
  expect(JSON.stringify(messages)).not.toContain("You cannot see pictures");
  expect(JSON.stringify(messages)).toContain("what is in this picture?");
});
