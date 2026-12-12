import type { ChatMessage } from "@golem/view";

const SLUGIFY = [
  'def slugify(name, sep="-"):',
  "    cleaned = name.strip().lower()",
  '    parts = [p for p in cleaned.split(" ") if p]',
  "    return sep.join(parts) + sep",
  "",
  'print(slugify("Hello World ", sep="*"))',
].join("\n");

const TWENTY = Array.from({ length: 20 }, (_, i) => `const value${String(i + 1)} = compute(${String(i + 1)});`).join("\n");

const mine = (id: string, text: string): ChatMessage => ({ id, role: "user", text, streaming: false, at: "2026-12-12T10:00:00" });

/** Your own messages with code in them, for the gallery. The last case sits beside an answer with its own code block. */
export const USER_CODE_CASES: { label: string; messages: ChatMessage[] }[] = [
  {
    label: "a sentence, a python block, a sentence",
    messages: [mine("c1", "Why does this print `Hello*World*` and not `hello*world`?\n```python\n" + SLUGIFY + "\n```\nI want no trailing separator.")],
  },
  { label: "a block of 20 lines, folded", messages: [mine("c2", "Is this fine?\n```ts\n" + TWENTY + "\n```")] },
  {
    label: "inline code in a sentence",
    messages: [mine("c3", "Run `pnpm test` and then `git status`, and `` a ` b `` too. # not a heading, <b>not bold</b>, [a](b).")],
  },
  {
    label: "a block with a very long line",
    messages: [mine("c4", "```sh\ncurl -sS https://example.com/api/v1/items?filter=" + "abcdefghij".repeat(14) + " | jq .\n```")],
  },
  {
    label: "your block beside an answer with its own",
    messages: [
      mine("c5", "Fix this:\n```python\n" + SLUGIFY + "\n```"),
      {
        id: "c5a",
        role: "assistant",
        text: 'Drop the last separator:\n\n```python\ndef slugify(name, sep="-"):\n    return sep.join(name.strip().lower().split())\n```\n\nThat is all.',
        streaming: false,
      },
    ],
  },
];
