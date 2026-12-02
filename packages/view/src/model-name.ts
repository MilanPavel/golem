// A model's id as a short, readable name, for a place with little room (a fact in a header).

const UPPER = new Set(["gpt", "llm", "glm"]);

/**
 * The part of a model id after the provider's slash, made readable: `anthropic/claude-haiku-5-5` is `Haiku 5.5`,
 * `deepseek/chat` is `Chat`, `qwen3.5:9b` is `Qwen3.5 9b`. The vendor word `claude` is dropped, and numbers that
 * follow each other join with a dot. Never empty: an id that reads as nothing comes back as it was.
 */
export function shortModelName(id: string): string {
  const name = id.slice(id.lastIndexOf("/") + 1);
  const words: string[] = [];
  for (const part of name.split(/[-_:\s]+/)) {
    if (part === "" || (part.toLowerCase() === "claude" && words.length === 0)) continue;
    const last = words[words.length - 1];
    if (/^\d+$/.test(part) && last !== undefined && /^\d+(\.\d+)*$/.test(last)) words[words.length - 1] = `${last}.${part}`;
    else words.push(UPPER.has(part.toLowerCase()) ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1));
  }
  return words.length === 0 ? id : words.join(" ");
}
