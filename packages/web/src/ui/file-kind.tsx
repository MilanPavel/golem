/** What kind a file is, for the mark on its chip and row. One small table; a kind that is not in it gets `FALLBACK`. */
export type FileKind = {
  /** The little label on the mark: "rs", "TXT", "CSV". */
  mark: string;
  /** What to say in words: "Rust code", "text", "table". */
  kind: string;
};

const FALLBACK: FileKind = { mark: "FILE", kind: "file" };

/** Code, by extension: the language is what the person reads, the extension is what the mark says. */
const CODE: Record<string, string> = {
  rs: "Rust",
  py: "Python",
  ts: "TypeScript",
  tsx: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  go: "Go",
  java: "Java",
  kt: "Kotlin",
  swift: "Swift",
  c: "C",
  h: "C",
  cpp: "C++",
  hpp: "C++",
  cs: "C#",
  rb: "Ruby",
  php: "PHP",
  sh: "Shell",
  zsh: "Shell",
  sql: "SQL",
  html: "HTML",
  css: "CSS",
  lua: "Lua",
};

/** Everything else by extension. Add pdf and the like here. Sound extensions match `SOUND_MIMES` in the daemon. */
const OTHER: Record<string, FileKind> = {
  txt: { mark: "TXT", kind: "text" },
  md: { mark: "MD", kind: "markdown" },
  markdown: { mark: "MD", kind: "markdown" },
  json: { mark: "JSON", kind: "data" },
  yaml: { mark: "YAML", kind: "data" },
  yml: { mark: "YAML", kind: "data" },
  toml: { mark: "TOML", kind: "data" },
  csv: { mark: "CSV", kind: "table" },
  tsv: { mark: "TSV", kind: "table" },
  log: { mark: "LOG", kind: "log" },
  pdf: { mark: "PDF", kind: "PDF" },
  mp3: { mark: "MP3", kind: "sound" },
  wav: { mark: "WAV", kind: "sound" },
  m4a: { mark: "M4A", kind: "sound" },
  aac: { mark: "AAC", kind: "sound" },
  ogg: { mark: "OGG", kind: "sound" },
  oga: { mark: "OGG", kind: "sound" },
  opus: { mark: "OPUS", kind: "sound" },
  flac: { mark: "FLAC", kind: "sound" },
  webm: { mark: "WEBM", kind: "sound" },
  amr: { mark: "AMR", kind: "sound" },
  aif: { mark: "AIFF", kind: "sound" },
  aiff: { mark: "AIFF", kind: "sound" },
};

/** The kind of a file, from its name. A name is untrusted: it is only read for its last extension. */
export function fileKind(name: string): FileKind {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  const language = CODE[ext];
  if (language !== undefined) return { mark: ext, kind: `${language} code` };
  return OTHER[ext] ?? FALLBACK;
}

/** The square mark of a kind. */
export function FileMark({ name, className = "" }: { name: string; className?: string }) {
  const { mark } = fileKind(name);
  return (
    <span aria-hidden="true" data-mark className={`grid size-10 flex-none place-items-center rounded-lg border border-line bg-sunken text-xs font-semibold text-ink-soft ${className}`}>
      {mark}
    </span>
  );
}

/** A name cut in the middle, so the end of it, the extension, stays in view. Screen readers get the whole name from the box around it. */
export function MiddleName({ name, className = "" }: { name: string; className?: string }) {
  const dot = name.lastIndexOf(".");
  const tailLength = dot > 0 ? Math.min(name.length - dot + 3, 12) : 0;
  const cut = Math.max(0, name.length - tailLength);
  return (
    <span data-name className={`flex min-w-0 ${className}`}>
      <span className="sr-only">{name}</span>
      <span aria-hidden="true" className="truncate whitespace-pre">
        {name.slice(0, cut)}
      </span>
      <span aria-hidden="true" className="flex-none whitespace-pre">
        {name.slice(cut)}
      </span>
    </span>
  );
}

/** A text file the page named `pasted.txt`, `pasted-2.ts` and so on: the name is the only sign a large paste leaves, because the protocol says no more. */
export function isPastedName(name: string): boolean {
  return /^pasted(-\d+)?\.[a-z0-9]{1,8}$/i.test(name);
}
