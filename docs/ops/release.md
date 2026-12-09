# Releasing

How a version of golem is cut, signed, and published, and how the Homebrew tap is set up. [Building and checking](build.md) covers the code and CI. [Running](run.md) covers installing and keeping golem going.

## Releases

A release is two things: its **notes**, a section in `CHANGELOG.md`, and its **files**, built and published by `release.yml` when a version tag is pushed. The notes come first, because `CHANGELOG.md` is a file on `main`, and `main` changes only through a pull request. The tag then goes on the commit that has the notes ([ADR-024](../adr/024-commits-prs-releases.md)).

Nothing is released when a pull request merges. Merged changes wait on `main` until you decide to release them.

<p align="center">
  <img src="../images/release-flow.gif" alt="An animation of a release in eight steps: commits land on main; just changelog sorts them into Features, Fixes, Docs, and left out; just release opens a PR that adds a 0.2.0 section on top of CHANGELOG.md; the PR is edited, checked, and squash-merged; just tag puts v0.2.0 on that commit; release.yml checks the notes, builds, signs, verifies, and publishes; the GitHub release shows the same section as CHANGELOG.md; and the whole loop" width="900">
</p>

The animation walks through a release of 0.2.0. The steps below say the same in words.

### Step by step

```mermaid
flowchart LR
  c["just changelog<br/>(preview)"] --> r["just release"]
  r --> pr["release PR:<br/>CHANGELOG.md<br/>gets v0.2.0"]
  pr -->|"review, edit,<br/>squash merge"| main["main: chore(release): v0.2.0"]
  main --> t["git pull<br/>just tag"]
  t -->|"push tag v0.2.0"| wf["release.yml:<br/>build, sign, check,<br/>publish"]
```

All of it runs on `main` in your main checkout, up to date with GitHub.

1. **See what is waiting.** `just changelog` prints the notes the next release would get. It changes nothing.
2. **Open the release PR.** `just release` works out the next version from the commits since the last tag (below), or takes one: `just release 0.3.0`, `just release 0.2.0-rc.1`. It creates the branch `release/v0.2.0`, puts a new `## [0.2.0] - <date>` section at the top of `CHANGELOG.md`, commits it as `chore(release): v0.2.0`, pushes, opens the PR, and switches back to `main`. It refuses when `main` has local changes, is behind GitHub, the tag exists, or there is nothing user-facing to release.
3. **Edit the notes if they need it.** The PR is the place. Reword a line, merge two, drop an internal one, or add a sentence on top. Commit on the release branch and push. The commit messages are a first draft, and what is in `CHANGELOG.md` when the PR merges is what users read.
4. **Merge** once the checks are green (squash, like every PR).
5. **Tag.** `git pull`, then `just tag`. It checks that the newest commit on `main` is a `chore(release): vX.Y.Z` commit, that the tag does not exist yet, and that `CHANGELOG.md` has its section. Then it creates the tag `vX.Y.Z`, pushes it, and prints the link to the workflow run.
6. **Watch the workflow** (below). When it ends, the release is on GitHub with the `CHANGELOG.md` section as its notes, and a stable version has a pull request on the Homebrew tap.

If something is merged to `main` between steps 4 and 5, `just tag` refuses, because the newest commit is no longer the release. Release again with `just release`, which writes a new version.

### Which version comes next

`just release` with no version reads the commit types since the last stable tag ([CONTRIBUTING.md](../../CONTRIBUTING.md)):

| Since the last release there is at least one… | 0.x (today) | 1.0 and later |
|---|---|---|
| breaking change (`feat!:`, `BREAKING CHANGE:`) | minor: 0.1.0 → 0.2.0 | major: 1.4.2 → 2.0.0 |
| `feat` | minor: 0.1.0 → 0.2.0 | minor: 1.4.2 → 1.5.0 |
| only `fix`, `perf`, … | patch: 0.1.0 → 0.1.1 | patch: 1.4.2 → 1.4.3 |

Leaving 0.x is a choice: `just release 1.0.0`.

### What goes into the notes

`cliff.toml` decides. Each commit's first line becomes one bullet, with its scope in bold and the PR number as a link, under **Features** (`feat`), **Fixes** (`fix`), **Performance** (`perf`), **Reverts**, or **Docs**. `refactor`, `test`, `build`, `ci`, `chore`, `style`, `docs(plan)`, and the release commits themselves are left out. A commit that is not conventional lands under **Other**. Older `Scope - text` commits are read as `feat(scope): text`.

A section, once written, is never written again. `just release` only adds a new one above it, so an edit in a release PR stays.

### Prereleases

A version with a `-`, such as `0.2.0-rc.1`, makes a prerelease: the same steps, a GitHub release marked as a prerelease, and no Homebrew update. It gets its own `CHANGELOG.md` section. A prerelease tag does not count as "the last release": `0.2.0-rc.2` and then `0.2.0` each list everything since `0.1.0`, and the version worked out next is still `0.2.0`.

### What the workflow does with the tag

```mermaid
flowchart LR
  tag["push tag v0.1.0"] --> build
  subgraph build ["build — Mac"]
    b1["tag = version?<br/>notes in CHANGELOG.md?"] --> b2["just check"] --> b3["just dist<br/>(signed)"] --> b4["check-signature,<br/>smoke-dist"] --> b5["just package"] --> b6["draft release"]
  end
  build --> verify
  subgraph verify ["verify — a fresh Mac, no build tools"]
    v1["download the draft"] --> v2["checksum,<br/>signatures,<br/>--version"] --> v3["smoke test"]
  end
  verify --> publish["publish the release"]
  publish --> tap["pull request on the<br/>Homebrew tap<br/>(stable versions only)"]
```

- The release has `golem-<version>-<os>-<arch>.tar.gz` and a `.sha256` for each of `darwin-arm64` (signed, built on `macos-15`), `linux-x64` (`ubuntu-22.04`) and `linux-arm64` (`ubuntu-22.04-arm`); the tree is built with uv's own Python so it runs on Ubuntu 22.04 and newer, and the build fails if a file in it needs a glibc newer than 2.35 (`scripts/check_glibc.py`). An archive unpacks to one folder, `golem-<version>-<os>-<arch>/`. A stable release (no `-` in the tag) also has each archive and its `.sha256` under a stable name, `golem-linux-x64.tar.gz`, `golem-linux-arm64.tar.gz` and `golem-darwin-arm64.tar.gz` (the `.sha256` line names the stable file), so `releases/latest/download/golem-linux-x64.tar.gz` never changes; `tar -xzf … --strip-components=1 -C ~/.local/opt/golem` gives `bin/golem`. A prerelease has only the versioned names. The `verify` job downloads the stable archive of its platform, checks the checksum, unpacks it with `--strip-components=1` and runs `bin/golem --version`. The three builds run side by side and upload their archive as a workflow artifact; one `draft` job makes the draft release from them. Only the Mac build runs the check and signs. It is `just check` with one change: the Python tests run as `just test-py-retry`, which reruns the failed tests once and passes with a `Flaky tests` warning if they pass the second time. Each archive is verified on its own kind of runner, and only the `darwin-arm64` checksum goes to the Homebrew formula.
- The Mac build also makes `Golem.app` ([ADR-066](../adr/066-desktop-app.md)) from the signed tree and ships it as a DMG. See [The Mac app](#the-mac-app).
- The notes are the tag's `CHANGELOG.md` section, printed by `scripts/changelog.sh notes`. A tag pushed by hand, without a section, fails in the first step, before anything is built.
- A tag with a `-`, such as `v0.2.0-rc.1`, makes a prerelease.
- Nothing is published until a clean runner has checked the exact files users download. If a job fails, the draft stays. Fix the cause, then re-run the workflow. The build replaces the draft's files, and its notes with the current `CHANGELOG.md` section of the tagged commit. A published release is never replaced; release a new version.

### The Mac app

The `build` job, after the archive, runs `just desktop` with the tree it just signed, so the app carries the release tree byte for byte, then:

| Step | What it does |
|---|---|
| Sign the app | `scripts/package_app.sh sign`: checks the signatures inside the tree (`sign_dist.py check`), then signs the bundle. The tree is not signed again, so its entitlements stay. The shell needs none. In `devid` mode: hardened runtime and Apple's timestamp |
| Size budget | `scripts/check_app.py size`: fails when the app is more than 15 MB larger than its tree. Today the shell adds 3.6 MB. Prints both sizes |
| Memory budget (manual) | The tray-only app stays under 40 MB of footprint. Check by hand on a Mac: start `Golem.app/Contents/MacOS/golem-desktop --hidden` with a scratch `GOLEM_HOME`, wait 10 s, run `footprint <pid>` (expect about 23 MB, no WebKit helper processes, no `golem web` child), then quit. Not in CI: the runner has no GUI session for a tray |
| DMG | `scripts/package_app.sh dmg`: `Golem.app` and an Applications link, lzma-compressed (about 61 MB for a 178 MB app) |
| Notarize (`devid`) | `scripts/notarize.sh` on the DMG, then `xcrun stapler staple` and `validate`. The checksum is made after stapling |

The release gets `Golem-<version>-darwin-arm64.dmg` and its `.sha256`. A separate `verify-app` job, on a fresh runner, downloads them, marks the DMG as quarantined like a browser does, mounts it, copies the app out, and runs `check_app.py verify` (bundle signature, the tree's signatures, the identifier, `golem --version` of the tree inside) and `smoke_dist.py` on that tree. In `devid` mode it also runs `stapler validate`, `spctl --assess --type open --context context:primary-signature` on the DMG and `spctl --assess --type execute` on the app, and checks the Team ID. `publish` waits for it.

| `MACOS_SIGN_MODE` | The DMG | Stable name `Golem-darwin-arm64.dmg` | Cask |
|---|---|---|---|
| `devid` | notarized and stapled | published, for the download link and the cask | rendered and put in the tap's pull request |
| `selfsigned` (no Apple notarization possible) | built and checked, **not notarized**; the release notes say so | not published | not updated |

A browser download of a self-signed DMG is blocked by Gatekeeper, which is why only the versioned file is published then, with a warning in the notes. `releases/latest/download/Golem-darwin-arm64.dmg` is the link for the site.

The cask `golem-app` (`packaging/homebrew/golem-app.rb.in`, rendered by `scripts/render_formula.sh <version> <sha256> <owner/repo> golem-app.rb.in`) goes to `Casks/golem-app.rb` in the same tap pull request as the formula. The formula is unchanged, except for a caveat: install the formula or the cask, not both, because they share one launchd job.

### The Linux app

The job `app-linux` runs on `ubuntu-22.04` (x64) and `ubuntu-22.04-arm` (arm64), after `build`: an AppImage carries the libraries it was built against, so the oldest base runs on the most systems. It unpacks the Linux archive `build` made, so the app carries the release tree byte for byte, and `scripts/package_app_linux.sh` does the rest.

| Step | What it does |
|---|---|
| `build` | Runs `pnpm tauri build --bundles appimage` with a stand-in tree (linuxdeploy rewrites every ELF file it sees, which breaks golem's executables), then extracts the AppImage, copies the real tree in with `cp -a`, writes `libexec/install-kind` (`app`) and packs it again with a pinned appimagetool (1.9.0, checksum verified) and the runtime Tauri used. No deb, no rpm. `APPIMAGE_EXTRACT_AND_RUN=1` means no FUSE is needed to build |
| `check` | Extracts the AppImage and looks for the tree, `libwebkit2gtk-4.1` and `libayatana-appindicator3` (the tray), and runs `golem --version` of the tree inside. Given the build's tree it compares every file of `bin/` and `libexec/` with it, byte for byte (only `install-kind` may differ) |
| `tarball` | The same files as `Golem-<version>-linux-<arch>-app.tar.gz` (`-app`: GitHub compares asset names without case, and `golem-<version>-linux-<arch>.tar.gz` is the command's archive): the extracted AppDir, started with `Golem/AppRun`. For a computer without FUSE 2 |
| Sign | `pnpm tauri signer sign` on the AppImage (`.sig`), and the feed entries `linux-x86_64`, `linux-x86_64-appimage` or the `aarch64` pair, with the same key as the Mac. The Tauri updater downloads the AppImage itself and replaces the file in place |

The release gets `Golem-<version>-linux-x64.AppImage` and `-arm64.AppImage` (each with `.sha256` and `.sig`), the two `-app.tar.gz` files, and a stable release also `Golem-linux-x64.AppImage` and `Golem-linux-arm64.AppImage`, which the download buttons use. The Mac and the Linux builds each write their part of the feed (`feed-*.json`); the `draft` job joins them into the one `latest.json` with `scripts/update_feed.py --merge`.

The job `verify-app-linux` opens the draft on fresh runners, `ubuntu-22.04` and `ubuntu-24.04`, x64 and arm64: checksums, `package_app_linux.sh check`, `smoke_dist.py` on the tree inside, and the app started under `xvfb-run` for 20 seconds with `--hidden` (it must stay alive and keep its copy of the tree). The tar.gz starts the same way. It also runs `--appimage-version` on the plain AppImage and prints a notice whether it needs FUSE 2 on that image. `publish` waits for it. The same checks run for every pull request that touches `apps/desktop` (ci.yml, `desktop-linux`), with a placeholder tree.

What a pipeline cannot show: how the page looks in WebKitGTK, and how the tray looks in a real desktop. The pull request of the app has a checklist for a VM.

### Updates inside the app

The app checks for a newer release a minute after it starts, then once a day, and on the tray item "Check for updates…". It has its own key pair, not the Apple certificate: the plugin installs only an archive whose signature matches the public key built into the app.

**One-time setup, by hand.** The private key never goes into the repository.

1. On your Mac: `cd apps/desktop && pnpm tauri signer generate -w ~/golem-updater.key` (choose a password). It prints the public key and writes the private key file.
2. In the repository settings add the secret `TAURI_SIGNING_PRIVATE_KEY` (the content of `~/golem-updater.key`), the secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and the variable (not secret) `TAURI_UPDATER_PUBKEY` (the public key line, from `~/golem-updater.key.pub`).
3. Keep the key file safe. A user's app trusts only this key, so losing it means every installed app needs a manual download of a build with a new key.

**What a release does.** After signing the app, the `build` job makes `Golem-<version>-darwin-arm64.app.tar.gz` from the same `Golem.app` as the DMG, signs it with `pnpm tauri signer sign` (`.sig`), and writes its part of the feed with `scripts/update_feed.py` (the version, the release notes, the archive's URL and signature for `darwin-aarch64`). The Linux jobs write theirs for the AppImages (see The Linux app). The `draft` job joins the parts into `latest.json` and uploads it with the archives and the DMG. The app is built with `GOLEM_UPDATER_PUBKEY` (compiled in) and with the tag as its own version, which the updater compares with the feed.

**Without the key pair** the release still goes out: the update step prints a notice and makes no archive and no `latest.json`, and the app of that release has the updater off (the tray says "Updates are off in this build"). Installed apps do not update to it.

**Channels.** The app reads `https://github.com/<owner>/<repo>/releases/latest/download/latest.json`. GitHub's "latest" never names a prerelease, so a prerelease (a `-` in the tag) uploads its own `latest.json` that the stable feed never reaches; the app also refuses a prerelease version from the stable feed. To test an update, install version N, publish N+1 as a prerelease, and start the app with `GOLEM_UPDATE_URL=https://github.com/<owner>/<repo>/releases/download/v<N+1>/latest.json` (https only; this also allows the prerelease).

**After an install.** The new app is on disk, the old one still runs. The app asks `golem status --json` every 30 seconds until no turn runs and nothing waits for the user, then runs `golem daemon restart` (the new daemon; the gateway comes back with the app). The tray then shows "Update ready: restart Golem"; the click waits for a quiet daemon again, stops the app's own daemon and gateway, and starts the new app. Chats are kept: they live in `~/.golem`. The hint that tells a user of another install about a newer version is #830, not part of this.

### When something goes wrong

| What happened | What to do |
|---|---|
| The release PR's notes are wrong | Edit `CHANGELOG.md` on the release branch and push, before merging |
| You merged, and want different notes | If the tag is not pushed yet: a normal PR that edits the section, then `just release` again for a new version. If the release is published: edit the notes on GitHub's release page, and fix `CHANGELOG.md` in a normal PR so the two agree |
| `just tag` says the last commit is not a release | Something merged after the release PR. Either run `just release` again for a new version, or `just tag 0.2.0` to tag `main` as it is now with the notes already written for 0.2.0 |
| The workflow failed, and the cause is the runner or a secret | Re-run the failed jobs on GitHub. The tag stays |
| The workflow failed, and the code needs a fix | The draft stays, unpublished. Delete the tag (`git push --delete origin v0.2.0 && git tag -d v0.2.0`) and the draft on GitHub. Merge the fix as a normal PR, then `git pull` and `just tag 0.2.0`. The tag goes on the commit with the fix, and the notes are the same section |
| You want to try the release process | `just release 0.2.0-rc.1`: a prerelease does not reach Homebrew. Delete it on GitHub afterwards |

## Signing

### Why golem is signed

golem keeps its secrets in the macOS Keychain ([API keys and the Keychain](run.md#_9-api-keys-and-the-keychain)): API keys and MCP server tokens today, and later hook tokens. This section says "key" for all of them. The Keychain protects each key from other programs on your Mac:
- The program that saved a key can read it without asking.
- Any other program can read it only after macOS shows a password dialog and you click Allow.

So macOS has to decide one thing every time the daemon asks for a key: *is this the same program that saved it?*

macOS answers this with the program's **code signature**, a seal stamped on the program file. What the seal says depends on how it was made:
- **Without a certificate** (an *ad-hoc* signature), the seal says only "this exact file". Every new build is a slightly different file. So after each upgrade, macOS sees a stranger and asks about every key again.
- **With a certificate**, the seal says "a program called `dev.golem.daemon`, signed by this certificate". Every release carries the same name and the same certificate. So after an upgrade, macOS sees the same program and does not ask.

Without signing, a password dialog would appear after every upgrade, once for every saved key. The daemon runs in the background, so these dialogs would pop up at random times, and the daemon would wait until someone answered. Signing makes upgrades silent.

That is the reason for the certificate. There is one more, smaller reason to sign at all: on Apple Silicon, macOS refuses to run a program file without a valid signature, even an ad-hoc one. `bun build --compile` leaves `bin/golem` with a broken signature, so every build is re-signed just so it starts.

Neither reason is about proving to Apple who made golem. That is what a paid Apple Developer ID and notarization do ([Developer ID and notarization](#developer-id-and-notarization)). Until the repository has them, golem uses a **self-signed** certificate: one we made ourselves. macOS does not have to trust it. It only has to recognise it again on the next release. So every release must be signed with the **same** certificate ([ADR-021](../adr/021-release-signing.md)).

### What it means for users

Users never see or install the certificate. There are no extra steps for signing itself. What they notice:

| Situation | What the user sees | What to do |
|---|---|---|
| New user installs a release and saves a key with `golem auth set` | Nothing. The daemon saved the key, so it owns it. | Nothing |
| Upgrade to a newer release | Nothing. The daemon reads keys through `/usr/bin/security`, which does not change between releases ([ADR-021](../adr/021-release-signing.md)). | Nothing |
| First start of a release that keeps keys saved by an older build | One Keychain dialog per key: "golem-daemon wants to use your confidential information" | Enter the Mac password and click **Always Allow**, once. The daemon then stores the key again through `security` ([API keys and the Keychain](run.md#_9-api-keys-and-the-keychain)), so it never asks again. |
| Archive downloaded in a browser instead of `curl` | macOS refuses to open `golem`, because a self-signed program is not notarized | Download with `curl` ([Installing today](run.md#_6-installing-today)), or run `xattr -dr com.apple.quarantine <the unpacked folder>` |
| We ever have to replace the certificate | Nothing for keys, which `security` guards. The certificate still names the daemon | Nothing |

Homebrew downloads with `curl`, so a `brew install` user ([Homebrew](run.md#_10-homebrew)) sees none of the dialogs above, except once, if they kept keys from an older build.

### How the seal decides

For the curious: the rule inside the signature is called the *designated requirement*.

| Signed with | The rule says | After an upgrade |
|---|---|---|
| Nothing, or ad-hoc (`-`) | "the file with this exact hash" | A new hash, so a new program. macOS asks about every key again. |
| golem's certificate | `identifier "dev.golem.daemon" and certificate leaf = H"<sha1>"` | Same identifier, same certificate, so the same program. No prompt. |

**What gets signed.** `scripts/sign_dist.py sign` runs at the end of every `just dist` on macOS:

1. It finds every Mach-O file (compiled program or library) in the tree: 17 today, mostly PyInstaller's libraries under `_internal/`.
2. It signs the libraries first, deepest folder first, then the two programs, each with a fixed identifier:

   | File | Identifier |
   |---|---|
   | `libexec/golem-daemon/golem-daemon` | `dev.golem.daemon` |
   | `bin/golem` | `dev.golem.cli` |

3. It then runs the same checks as `just check-signature`.

Two environment variables choose the certificate:

| Variable | Meaning | Default |
|---|---|---|
| `GOLEM_SIGN_IDENTITY` | The certificate's SHA-1 (or its name) | `-`, which means ad-hoc |
| `GOLEM_SIGN_KEYCHAIN` | Look for the certificate only in this keychain | every keychain in the search list |

A local build is ad-hoc unless you set them. Even then it is re-signed, because `bun build --compile` leaves `bin/golem` with a signature that does not match the file.

**What is left out, on purpose.**
- With the self-signed certificate: no *hardened runtime*. With a certificate that has no Apple team it makes macOS refuse to load PyInstaller's libraries. This is also why golem does not use PyInstaller's own signing option: it turns the hardened runtime on.
- With the self-signed certificate: no timestamp (`--timestamp=none`) and no notarization. Gatekeeper ignores a self-signed certificate. `curl` and Homebrew downloads are not checked by Gatekeeper, but an archive downloaded in a browser is blocked until the user allows it ([Installing today](run.md#_6-installing-today)). Developer ID, below, fixes both. Switching changes the signing rule once. Keys do not depend on it, because `security` guards them.

**Checking a tree.** `just check-signature [tree] [--identity-hash <sha1>]` fails if any of these is false:
- every Mach-O file passes `codesign --verify --strict`;
- both programs carry their identifiers;
- with `--identity-hash`, both are signed by that certificate;
- with `--team-id <id>` (Developer ID), every Mach-O file also has the hardened runtime and a secure timestamp, and both programs carry that Team ID.

It prints one line per program, with the signer or `ad-hoc`:

```
libexec/golem-daemon/golem-daemon: dev.golem.daemon, golem release signing
bin/golem: dev.golem.cli, golem release signing
```

### One-time setup (before the first tag)

1. Make the certificate on your Mac:

   ```bash
   sh scripts/make_signing_cert.sh ~/golem-signing
   ```

   It writes `~/golem-signing/golem-signing.p12`: an RSA 3072 key, valid for code signing only, for 20 years. An expired certificate would force the same re-approval as a new one. The script deletes the loose key file, and prints the certificate's SHA-1 and a random password for the `.p12`.
2. In the golem repository on GitHub, open the **Settings** tab, then **Secrets and variables > Actions** in the left sidebar. Add each secret on the **Secrets** tab with **New repository secret**, and the variable on the **Variables** tab with **New repository variable**. Do not use **Environment secrets**: the release workflow names no environment, so it cannot see them.

   | Kind | Name | Value |
   |---|---|---|
   | Secret | `MACOS_SIGN_P12_BASE64` | `base64 < ~/golem-signing/golem-signing.p12 \| pbcopy`, then paste |
   | Secret | `MACOS_SIGN_P12_PASSWORD` | the printed password |
   | Variable | `MACOS_SIGN_IDENTITY` | the printed SHA-1 (not secret: it is in every signature) |

3. Store the `.p12` and its password in a password manager, then delete `~/golem-signing`.

Without these settings a release fails at "Import the signing certificate". It never falls back to an ad-hoc build.

### What the release does with it

The `build` job decodes the `.p12` into a temporary keychain with a random password, and allows only `codesign` to use the key. It adds that keychain to the search list: codesign does not find a certificate outside the list, even with `--keychain`. It then sets `GOLEM_SIGN_IDENTITY` and `GOLEM_SIGN_KEYCHAIN` for `just dist`. The keychain is deleted at the end, even when the job fails. Both `build` and `verify` run `check-signature --identity-hash "$MACOS_SIGN_IDENTITY"`, so a release signed by any other certificate, or ad-hoc, is never published.

### Developer ID and notarization

With `MACOS_SIGN_MODE=devid` a release is signed with a **Developer ID Application** certificate, with the hardened runtime and Apple's timestamp, and notarized. A browser download then opens without a Gatekeeper block, and the signature carries your Apple Team ID.

**One-time setup** (the Account Holder of the paid Apple Developer account does the first step):

1. developer.apple.com, **Certificates, IDs & Profiles > Certificates > +**, choose **Developer ID Application**, and upload a certificate signing request (Keychain Access > Certificate Assistant > Request a Certificate from a Certificate Authority, saved to disk). Download the `.cer`, double-click it, then in Keychain Access > My Certificates export the certificate with its private key as a `.p12` with a password.
2. appstoreconnect.apple.com, **Users and Access > Integrations > App Store Connect API > Team Keys**, generate a key with the **Developer** role. Download the `.p8` once: Apple will not show it again. Note the **Key ID** and the **Issuer ID** shown above the list.
3. In the golem repository, **Settings > Secrets and variables > Actions** (repository secrets and variables, not environment ones):

   | Kind | Name | Value |
   |---|---|---|
   | Secret | `MACOS_DEVID_P12_BASE64` | `base64 < developer-id.p12 \| pbcopy`, then paste |
   | Secret | `MACOS_DEVID_P12_PASSWORD` | the `.p12` password |
   | Secret | `APPLE_API_KEY_ID` | the Key ID |
   | Secret | `APPLE_API_ISSUER` | the Issuer ID |
   | Secret | `APPLE_API_KEY_P8_BASE64` | `base64 < AuthKey_<id>.p8 \| pbcopy`, then paste |
   | Variable | `MACOS_TEAM_ID` | your 10-character Team ID (developer.apple.com, Membership details) |
   | Variable | `MACOS_SIGN_MODE` | `devid` (set this last; without it releases stay self-signed) |

4. Store the `.p12`, its password and the `.p8` in a password manager.

A release in `devid` mode fails at "Import the signing certificate" and names every missing secret or variable. It never falls back to self-signed.

**What the release does.** `just dist` signs with `GOLEM_SIGN_HARDENED=1`: `--options runtime --timestamp` on every Mach-O file, libraries first. `bin/golem` gets `packaging/macos/golem.entitlements`:

| Entitlement | Why |
|---|---|
| `com.apple.security.cs.allow-jit` | Bun's JavaScriptCore compiles JavaScript to machine code. Without it Bun falls back to its interpreter: a test loop took 11 s instead of 0.2 s. |
| `com.apple.security.cs.allow-unsigned-executable-memory` | Bun's JIT also writes executable memory outside `MAP_JIT`. |

`golem-daemon` needs no entitlement. The hardened runtime turns on library validation, which accepts a library signed by the same team, and `sign_dist.py` signs every library of the tree with the same identity. Add an entitlement only when `just smoke-dist` fails without it.

Then the `build` job checks the tree (`check-signature --team-id`), zips it, and runs `scripts/notarize.sh`: `xcrun notarytool submit --wait` with the API key. A tree of bare programs cannot be stapled, so Gatekeeper finds the ticket online by each file's code hash. The release still ships the `.tar.gz`. The `verify` job checks the Team ID again on the downloaded archive.

**Try it on your Mac.** With the certificate in your login keychain:

```bash
GOLEM_SIGN_HARDENED=1 GOLEM_SIGN_IDENTITY="Developer ID Application: <name> (<team>)" just dist
just check-signature "" --team-id <team>
ditto -c -k --keepParent dist/golem-<version>-darwin-arm64 /tmp/golem.zip
APPLE_API_KEY_ID=... APPLE_API_ISSUER=... APPLE_API_KEY_P8_BASE64="$(base64 < AuthKey_<id>.p8)" sh scripts/notarize.sh /tmp/golem.zip
just smoke-dist
```

`GOLEM_SIGN_TIMESTAMP=none` skips Apple's timestamp server for a test without a network. A release never sets it.

### Signing a local build the same way

Do this when you want a local daemon to keep the Keychain's trust across rebuilds:

```bash
security import golem-signing.p12 -k ~/Library/Keychains/login.keychain-db -P '<password>' -T /usr/bin/codesign
GOLEM_SIGN_IDENTITY=<sha1> just dist
just check-signature "" --identity-hash <sha1>
```

### Losing or replacing the certificate

**Never replace the certificate unless you have to.** A new certificate, a lost `.p12`, or an expired certificate all change the rule. Keys and data are not affected, because the daemon stores keys through `/usr/bin/security`. If you must rotate it, run the one-time setup again and say so in the release notes.


## Setting up the tap (once)

1. **Make the golem repository public.** Homebrew downloads the release and `brew audit` checks the homepage without logging in.
2. **Create the tap repository.** On GitHub: new repository, owner `MilanPavel`, name exactly `homebrew-golem`, **Public**, and tick **Add a README file**. The name must start with `homebrew-`: that is how `brew install milanpavel/golem/golem` finds it. The README gives it a `main` branch. Leave everything else empty: the first release fills it.
3. **Create a token for the release workflow.** GitHub, your profile, **Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token**:

   | Field | Value |
   |---|---|
   | Name | `golem release to homebrew-golem` |
   | Expiration | up to 1 year; put a reminder in your calendar |
   | Repository access | **Only select repositories**: `MilanPavel/homebrew-golem` |
   | Permissions | **Contents**: Read and write. **Pull requests**: Read and write. **Workflows**: Read and write (the release copies the tap's test workflow) |

4. **Store it in the golem repository**, not the tap: open the **Settings** tab, then **Secrets and variables > Actions** in the left sidebar. On the **Secrets** tab, click **New repository secret**, name it `HOMEBREW_TAP_TOKEN`, and paste the token. Use **Repository secrets**, not **Environment secrets**: no environment is needed.
5. **Optional, recommended:** in `homebrew-golem`, under **Settings > Branches**, protect `main` and require the `formula` check before merging.
6. **Release a stable version**, for example `git tag v0.1.0 && git push origin v0.1.0`. When the release is published, the `tap` job opens the pull request `golem 0.1.0` on the tap. The first one also adds the README and the test workflow. Merge it when `test` passes.

If the token is missing or has expired, the release is still published, and only the `tap` job fails. Renew the token, then re-run that job.

## What must be true before a colleague can use it

| Requirement | Why |
|---|---|
| Both repositories are **public** | Homebrew downloads the formula and the archive without logging in |
| The build is **signed with a stable identity** ([Signing](#signing)) | Without it, the Keychain asks again after every upgrade |
| The Mac is **Apple Silicon** (M1 or newer) | Only a `darwin-arm64` build exists. The formula refuses to install on an Intel Mac |
| **Notarization** (Apple's malware scan) is not needed for Homebrew | Homebrew downloads formulae with `curl`, which does not mark files as "downloaded from the internet", so Gatekeeper does not block them. A browser download needs `MACOS_SIGN_MODE=devid` ([Developer ID](#developer-id-and-notarization)) |
