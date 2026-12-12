import assert from "node:assert/strict";
import { test } from "node:test";

import { joinUserCode, parseUserCode, type UserCodeSegment } from "./user-code.ts";

const kinds = (segments: readonly UserCodeSegment[]) => segments.map((s) => s.kind);

test("a block between two sentences", () => {
  const text = "Why?\n```python\nprint(1)\n```\nThanks";
  const segments = parseUserCode(text);
  assert.deepEqual(segments, [
    { kind: "text", text: "Why?" },
    { kind: "block", code: "print(1)", language: "python", raw: "\n```python\nprint(1)\n```\n" },
    { kind: "text", text: "Thanks" },
  ]);
  assert.equal(joinUserCode(segments), text);
});

test("two blocks with text between", () => {
  const text = "a\n```\none\n```\nmiddle\n```js\ntwo\n```";
  const segments = parseUserCode(text);
  assert.deepEqual(kinds(segments), ["text", "block", "text", "block"]);
  assert.equal(segments[3]?.kind === "block" && segments[3].language, "js");
  assert.equal(joinUserCode(segments), text);
});

test("two blocks next to each other, a block alone, an empty block", () => {
  const text = "```\na\n```\n```\n```";
  const segments = parseUserCode(text);
  assert.deepEqual(kinds(segments), ["block", "block"]);
  assert.equal(segments[1]?.kind === "block" && segments[1].code, "");
  assert.equal(joinUserCode(segments), text);
});

test("tilde fences, and a closing fence that is longer", () => {
  const tilde = parseUserCode("~~~sh\nls\n~~~");
  assert.deepEqual(tilde, [{ kind: "block", code: "ls", language: "sh", raw: "~~~sh\nls\n~~~" }]);
  const longer = parseUserCode("```\nx\n`````");
  assert.equal(longer[0]?.kind, "block");
  // A shorter fence, or the other character, does not close it.
  const inner = parseUserCode("````\n```\nx\n````");
  assert.deepEqual(inner[0], { kind: "block", code: "```\nx", language: "", raw: "````\n```\nx\n````" });
  assert.deepEqual(kinds(parseUserCode("```\nx\n~~~")), ["text"]);
});

test("a language word is the first word of the info string", () => {
  const [block] = parseUserCode("```ts title=a.ts\nconst a = 1\n```");
  assert.equal(block?.kind === "block" && block.language, "ts");
});

test("inline code, single and double backticks", () => {
  const text = "use `a*b` and ``x ` y`` here";
  const segments = parseUserCode(text);
  assert.deepEqual(segments, [
    { kind: "text", text: "use " },
    { kind: "inline", code: "a*b", raw: "`a*b`" },
    { kind: "text", text: " and " },
    { kind: "inline", code: "x ` y", raw: "``x ` y``" },
    { kind: "text", text: " here" },
  ]);
  assert.equal(joinUserCode(segments), text);
});

test("an unmatched backtick, or code across lines, is plain", () => {
  for (const text of ["one ` two", "a `b\nc` d", "``a` b"]) {
    assert.deepEqual(parseUserCode(text), [{ kind: "text", text }]);
  }
});

test("an unclosed fence is plain text", () => {
  const text = "look\n```python\nprint(1)";
  assert.deepEqual(parseUserCode(text), [{ kind: "text", text }]);
});

test("a fence not at the start of a line is plain", () => {
  for (const text of ["say ```x\ny\n``` ok", "    ```\nx\n```", "a ``` b ``` c"]) {
    const segments = parseUserCode(text);
    assert.ok(!kinds(segments).includes("block"), text);
    assert.equal(joinUserCode(segments), text);
  }
  assert.deepEqual(kinds(parseUserCode("   ```\nx\n```")), ["block"]);
});

test("text that only looks like markdown stays plain and byte for byte", () => {
  const text = "# title\n* item\n<b>x</b>\n[a](b)\n  indented **bold** _it_\n> quote";
  assert.deepEqual(parseUserCode(text), [{ kind: "text", text }]);
  const mixed = `${text}\n\`\`\`\ncode\n\`\`\`\n${text} \`k\``;
  assert.equal(joinUserCode(parseUserCode(mixed)), mixed);
});

test("the segments always join back", () => {
  for (const text of ["", "\n", "```\n```", "a\n\n```\nb\n```\n\nc\n", "x\r\n```\r\ny\r\n```\r\n", "~~~\n```\n~~~ tail"]) {
    assert.equal(joinUserCode(parseUserCode(text)), text);
  }
});
