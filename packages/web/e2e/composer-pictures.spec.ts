import { expect, test } from "./fixtures.ts";
import { composer, railConnected, startStack, youSaid } from "./stack.ts";

// A 2 × 1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8AAQgAL/AL+XdyCPwAAAABJRU5ErkJggg==", "base64");

test("a picture picked in the composer uploads, shows as a chip, and goes with the message", async ({ page, rig }) => {
  const stack = await startStack(rig);
  await page.goto(stack.gateway.url);
  await expect(railConnected(page)).toBeVisible();

  await page.getByLabel("Choose pictures").setInputFiles({ name: "board.png", mimeType: "image/png", buffer: PNG });
  const chip = page.getByRole("list", { name: "Pictures" }).getByRole("listitem");
  await expect(chip).toContainText("board.png");
  // Shrunk and re-encoded in the browser, then uploaded: the chip shows its size, not the progress.
  await expect(chip).toContainText("2 × 1");
  await expect(chip).not.toContainText("Uploading");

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
