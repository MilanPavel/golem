// The version the home page's download button shows: the newest stable release in CHANGELOG.md,
// read at build time. It is not a typed string, and it needs no git tags (CI checks out with them,
// a fresh clone may not have them).

/** The newest stable `## [x.y.z]` heading in a changelog; null when there is none. */
export function latestVersion(changelog: string): string | null {
  return changelog.match(/^## \[(\d+\.\d+\.\d+)\]/m)?.[1] ?? null;
}
