// What the install page and the home page point at. The release assets have stable names, so the
// links work for every version (docs/ops/release.md; the Linux names come from ticket 25.17).

export const REPO = "https://github.com/MilanPavel/golem";
export const LATEST = `${REPO}/releases/latest/download`;

/** The notarized DMG of the newest stable release. */
export const MAC_DMG = `${LATEST}/Golem-darwin-arm64.dmg`;
export const MAC_DMG_NAME = "Golem-darwin-arm64.dmg";

/** The Linux app, one AppImage per computer, named the same in every release. */
export type LinuxArch = "x64" | "arm64";
export const linuxAppImage = (arch: LinuxArch): string => `${LATEST}/Golem-linux-${arch}.AppImage`;
export const linuxAppImageName = (arch: LinuxArch): string => `Golem-linux-${arch}.AppImage`;

/** The tap that holds the formula (`golem`) and the cask (`golem-app`). */
export const TAP = "milanpavel/golem";
export const BREW_FORMULA = `brew install ${TAP}/golem`;
export const BREW_CASK = `brew install --cask ${TAP}/golem-app`;

/** The archives, one per computer, named the same in every release. */
export type Archive = "linux-x64" | "linux-arm64" | "darwin-arm64";

export const ARCHIVES: Record<Archive, { label: string; service: string }> = {
  "linux-x64": { label: "Linux x64", service: "a systemd user service" },
  "linux-arm64": { label: "Linux arm64", service: "a systemd user service" },
  "darwin-arm64": { label: "Mac", service: "a launchd agent" },
};

export const archiveUrl = (a: Archive): string => `${LATEST}/golem-${a}.tar.gz`;
