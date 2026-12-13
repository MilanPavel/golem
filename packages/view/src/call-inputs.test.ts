import assert from "node:assert/strict";
import { test } from "node:test";

import { fileCaption, inputDetail, inputFormText, inputRows, inputsHeading, inputsTotal } from "./call-inputs.ts";

const names = new Map([
  ["f1", "whiteboard.jpg"],
  ["f2", "Screenshot 14.02.png"],
  ["f3", "plant.jpg"],
]);

test("one picture: name, form and tokens from the call", () => {
  const rows = inputRows([{ file: "f2", form: "picture", tokens: 1180 }], [], names);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.name, "Screenshot 14.02.png");
  assert.equal(rows[0]?.detail, "Picture. Sent as a picture.");
  assert.equal(rows[0]?.tokensText, "1,180 tokens");
  assert.equal(inputsHeading(rows), "1 picture or file · 1.2K tokens");
});

test("three pictures: each form, and the total adds up", () => {
  const rows = inputRows(
    [
      { file: "f1", form: "description", tokens: 96, by: "gemma3:12b" },
      { file: "f2", form: "picture", tokens: 1180 },
      { file: "f3", form: "note", tokens: 20 },
    ],
    [],
    names,
  );
  assert.deepEqual(
    rows.map((r) => r.detail),
    ["Picture. Sent as a description by gemma3:12b.", "Picture. Sent as a picture.", "Picture. Sent as a note: the model cannot see it."],
  );
  assert.equal(inputsTotal(rows), 1296);
  assert.equal(inputsHeading(rows), "3 pictures and files · 1.3K tokens");
  assert.equal(inputFormText("description", "gemma3:12b"), "description by gemma3:12b");
  assert.equal(inputFormText("picture", null), "picture");
});

test("an unnamed file gets a plain word, and a text file says text", () => {
  const rows = inputRows([{ file: "zz", form: "text", tokens: 1 }], [], names);
  assert.equal(rows[0]?.name, "A picture or file");
  assert.equal(rows[0]?.tokensText, "1 token");
  assert.equal(inputDetail("text", null), "File. Sent as text.");
  assert.equal(inputDetail("text", "macos-vision"), "Picture. Sent as the words found in it by macos-vision.");
  assert.equal(inputFormText("text", "macos-vision"), "text by macos-vision");
});

test("without the call's inputs the files of the messages are listed with an estimate", () => {
  const rows = inputRows(
    [],
    [
      { files: [], picture_chars: 0 },
      { files: ["f1", "f2"], picture_chars: 4000 },
    ],
    names,
  );
  assert.deepEqual(
    rows.map((r) => [r.name, r.form, r.tokens]),
    [
      ["whiteboard.jpg", null, 500],
      ["Screenshot 14.02.png", null, 500],
    ],
  );
  assert.equal(rows[0]?.tokensText, "about 500 tokens");
  assert.deepEqual(inputRows(undefined, [{ files: [], picture_chars: 0 }], names), []);
});

test("the caption under a picture says what the model got", () => {
  assert.equal(fileCaption(undefined), null);
  assert.equal(fileCaption({ form: "description", by: "gemma3:12b", model: "qwen3:8b" }), "described by gemma3:12b");
  assert.equal(fileCaption({ form: "picture", by: null, model: "claude-sonnet-4-5" }), "seen by claude-sonnet-4-5");
  assert.equal(fileCaption({ form: "note", by: null, model: "qwen3:8b" }), "qwen3:8b could not read it");
  assert.equal(fileCaption({ form: "text", by: null, model: null }), "read as text");
  assert.equal(fileCaption({ form: "description", by: "gemma3:12b", model: "claude-sonnet-4-5", aged: true }), "sent as words now");
  assert.equal(fileCaption({ form: "text", by: "macos-vision", model: "qwen3:8b" }), "words read by macos-vision");
});
