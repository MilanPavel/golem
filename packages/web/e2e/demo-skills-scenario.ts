// The skills demo: a small notes app, tidepool, keeps a release-notes skill in .agents/skills. The
// clip lists the skill in Settings, then asks for the notes of 0.4.0. The model loads the skill,
// its script lists the commits since the last tag (after you allow it), and the notes come back
// in the project's format. The skill, the script, git and the approval are real.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { FakeModel } from "./fake-model.ts";

export const SKILLS_TITLE = "Release 0.4.0";
export const SKILLS_ASK = "Write the release notes for 0.4.0";
export const SKILLS_COMMAND = "sh .agents/skills/release-notes/scripts/commits.sh";

const SKILL_MD = `---
name: release-notes
description: Write release notes in tidepool's house format from the commits since the last tag. Use when the user asks for release notes, a changelog entry, or "what changed".
---

# Release notes

1. Run \`sh .agents/skills/release-notes/scripts/commits.sh\`. It lists the commits since the last tag, grouped as feat, fix and other.
2. Write the notes in this format and nothing else:

   \`\`\`
   ## <version> - <date>
   <one sentence that says what the release is about>
   ### Added
   - <what a user can now do> (#<number>)
   ### Fixed
   - <what no longer goes wrong> (#<number>)
   \`\`\`

3. Write for people who use the app, not for developers: no \`feat:\` or \`fix:\` prefixes, one line each.
4. Leave out other commits: dependency bumps, docs and refactors.
`;

const COMMITS_SH = `#!/bin/sh
# The commits since the last tag, grouped for the release notes.
set -eu
last=$(git describe --tags --abbrev=0)
echo "Commits since $last:"
for kind in feat fix; do
  echo
  echo "## $kind"
  git log "$last..HEAD" --no-merges --pretty=format:'%s' | grep "^$kind" || true
done
echo
echo
echo "## other"
git log "$last..HEAD" --no-merges --pretty=format:'%s' | grep -v -e '^feat' -e '^fix' || true
echo
`;

const COMMITS_BEFORE = ["feat: weekly view for notes (#31)", "fix: keep the cursor in place after a paste (#35)"];
const COMMITS_AFTER = [
  "feat: export a week as a PDF (#41)",
  "fix: crash when a note has no title (#43)",
  "feat: dark mode follows the system setting (#44)",
  "chore: bump electron to 33.2",
  "fix: wrong week number in early January (#46)",
  "docs: explain the export menu",
];

/** A git project with a tag at 0.3.0, six commits after it, and the release-notes skill. */
export function writeTidepool(dir: string): string {
  mkdirSync(path.join(dir, ".agents/skills/release-notes/scripts"), { recursive: true });
  const git = (...args: string[]): void => {
    execFileSync("git", ["-c", "user.name=demo", "-c", "user.email=demo@example.com", ...args], { cwd: dir, stdio: "ignore" });
  };
  git("init", "-q", "-b", "main");
  writeFileSync(path.join(dir, "README.md"), "# tidepool\n\nA notes app that keeps a page for every week.\n");
  writeFileSync(path.join(dir, ".agents/skills/release-notes/SKILL.md"), SKILL_MD);
  writeFileSync(path.join(dir, ".agents/skills/release-notes/scripts/commits.sh"), COMMITS_SH);
  git("add", ".");
  git("commit", "-q", "-m", "Start tidepool");
  COMMITS_BEFORE.forEach((message, i) => {
    writeFileSync(path.join(dir, `history-${i}.txt`), `${message}\n`);
    git("add", ".");
    git("commit", "-q", "-m", message);
  });
  git("tag", "v0.3.0");
  COMMITS_AFTER.forEach((message, i) => {
    writeFileSync(path.join(dir, `change-${i}.txt`), `${message}\n`);
    git("add", ".");
    git("commit", "-q", "-m", message);
  });
  return dir;
}

export const RELEASE_NOTES =
  "## 0.4.0 - 2026-11-29\n" +
  "Tidepool 0.4.0 can export a week as a PDF, follows your system's dark mode, and fixes two bugs.\n\n" +
  "### Added\n" +
  "- Export a week as a PDF (#41)\n" +
  "- Dark mode follows the system setting (#44)\n\n" +
  "### Fixed\n" +
  "- No more crash when a note has no title (#43)\n" +
  "- The week number is right in early January (#46)";

/** Load the skill, run its script after approval, and write the notes. */
export function queueSkills(model: FakeModel, delayMs = 40): void {
  model.toolCall("load_skill", { name: "release-notes" }, { delayMs });
  model.toolCall("shell", { command: SKILLS_COMMAND }, { delayMs });
  model.reply(RELEASE_NOTES, { delayMs: 25 });
}
