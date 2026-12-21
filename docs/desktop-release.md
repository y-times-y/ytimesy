# Releasing the desktop app

How the ytimesy desktop app (`packages/desktop`) is built, signed, released,
updated and rolled back. Nothing here runs by itself: every release, publish
and promotion is a person's action.

## What ships

| System | Installer | Updates itself |
|---|---|---|
| macOS 12+ (Apple silicon and Intel) | `ytimesy-<v>-mac-universal.dmg` (`.zip` is the update) | Only when signed and notarized |
| Windows 10/11 (x64, arm64) | `ytimesy-<v>-windows-setup-<arch>.exe` (per-user, no admin prompt) | Yes (unsigned shows SmartScreen) |
| Linux (x64; AppImage also arm64) | `ytimesy-<v>-linux-x86_64.AppImage`, `ytimesy-<v>-linux-amd64.deb` | AppImage yes; `.deb` through its package |

**Only macOS is built and released for now.** The workflow's build matrix lists
macOS alone; Windows and Linux builds (and their configuration) are kept but
switched off until their own launch. Version numbers, channels and what each
kind of change needs: [desktop-versioning.md](desktop-versioning.md).

The window is the live web app (`https://ytimesy.com`), so most changes reach
desktop users with a web deploy and no new installer. A new installer is for
the shell: the main process, the preload bridge, local chats, packaging.

**Order:** deploy the web app before releasing a desktop build that needs it.
This build's GitHub and Google sign-in uses `/api/desktop/sign-in` and the
`/api/auth/desktop/*` endpoints, which exist only after the deploy of this
branch.

## Build

```sh
pnpm install && (cd packages/desktop && pnpm install)
cd packages/desktop
pnpm dist          # this OS's installers in release/ (unsigned without the secrets below)
pnpm dist:dir      # unpacked app only (quick check)
```

macOS builds only on a Mac, Windows only on Windows (or CI), Linux on Linux.

## Release workflow

The workflow is `.github/workflows/desktop.yml` (live).

What it does:

1. **Tag `desktop-v<version>`** (for example `desktop-v0.2.0`, or
   `desktop-v0.3.0-beta.1`): tests, typechecks, runs the Linux end-to-end
   harnesses, builds all three systems, and makes a **draft** release
   `desktop-v<version>` with the installers and the update files
   (`latest*.yml`, their URLs pointing at that release). Nothing is public.
2. **Check the draft**: install it on a Mac and a Windows PC with the checklist
   below, then publish the draft (GitHub › Releases).
3. **Promote** (Actions › Desktop › Run workflow › `promote`, version, channel):
   copies that version's update files to the channel's feed release,
   `desktop-stable` or `desktop-beta`. A pre-release version (one with a
   suffix, like `0.2.0-beta.2`) goes to both feeds, whatever channel is chosen:
   a fresh install of a beta build follows Beta, an app saved on Stable follows
   Stable, and a feed left behind would silently miss the release. Installed apps on that channel see it
   within about four hours (or at their next start) and install it when they
   quit.

Run with `build` to get the installers as workflow artifacts without a release.

## The first release, step by step (macOS)

Do these in order. Steps marked **owner** need an account or a go that only the
owner has; nothing else here needs a secret.

1. **Owner: the Apple secrets.** Add five GitHub repository secrets
   (Settings > Secrets and variables > Actions; never in chat, files or ytimesy
   project secrets): `DESKTOP_MAC_CSC_LINK` (the Developer ID Application
   certificate exported as `.p12`, base64-encoded), `DESKTOP_MAC_CSC_KEY_PASSWORD`
   (that file's password), `DESKTOP_APPLE_ID` (the Apple ID email),
   `DESKTOP_APPLE_APP_SPECIFIC_PASSWORD` (an app-specific password from
   appleid.apple.com) and `DESKTOP_APPLE_TEAM_ID` (`BD8JW9XU46`). The
   certificate **"Developer ID Application: Het Patel (BD8JW9XU46)" is already
   in the owner's Keychain**; export it from Keychain Access (select the
   certificate with its private key > Export > `.p12`), then
   `base64 -i cert.p12 | gh secret set DESKTOP_MAC_CSC_LINK` and
   `gh secret set DESKTOP_MAC_CSC_KEY_PASSWORD`, and delete the `.p12`.
2. **Owner: the web deploy and settings.** The web app that the desktop build
   needs is deployed first (this branch's merge to `main`, the production
   migrations, the deploy: see desktop-deploy-handoff.md). Leave
   `YTIMESY_DESKTOP_MIN_VERSION` unset for the first release.
3. **The changelog.** In `packages/desktop/CHANGELOG.md` rename `Unreleased` to
   `[0.2.0-beta.1] - <date>`, add a fresh `Unreleased` above it, merge to `main`.
4. **Owner: the tag** from that `main` commit:
   `git tag desktop-v0.2.0-beta.1 && git push origin desktop-v0.2.0-beta.1`.
   The workflow tests, typechecks, builds the universal macOS installers
   (`.dmg` for people, `.zip` for updates), signs and notarizes them and makes a
   **draft** prerelease with the changelog section as its notes. Nothing is
   public.
5. **Check the draft** on a real Mac (the ten-minute check below), and:
   `codesign --verify --deep --strict --verbose=2 ytimesy.app`,
   `spctl -a -vv ytimesy.app` (should say "accepted, source=Notarized Developer
   ID") and `xcrun stapler validate ytimesy.app`.
6. **Owner: publish the draft** (GitHub > Releases).
7. **Owner: promote to Beta**: Actions > Desktop > Run workflow > `promote`,
   version `0.2.0-beta.1`, channel `beta`. Installed apps on Beta see it within
   about four hours (or at their next start). Share the `.dmg` with new users.
8. **Later, the same code as Stable**: tag `desktop-v0.2.0`, repeat 4 to 6, then
   promote `0.2.0` to `stable`. Start the next work as `0.3.0-beta.1`.
9. **Rolling back** is promoting the previous good version to the channel
   (below).

A tag build with no Apple secrets still produces a draft, but unsigned: it says
so in the run's summary, macOS needs right-click > Open, and that build cannot
update itself (the app tells its user "Updates need a signed build; download the
new version from the website").

## Updates, channels and rollback

- Each installed app reads its channel's feed (`src/updates.ts`):
  `https://github.com/y-times-y/ytimesy/releases/download/desktop-<channel>/latest*.yml`.
  People choose Stable or Beta in Help › Updates.
- **When it checks** (`src/updates.ts`): 15 seconds after launch, every hour,
  and 15 seconds after the computer wakes from sleep (several wakes make one
  check), so an app left open or minimized still finds a release. A failed check
  is tried once more after 2 minutes (the hourly polls go on); a failed download
  shows "failed" once and is tried again after 24 hours (the polls in between do
  not restart it, "Check for Updates…" does). Nothing checks while a version is
  downloading, ready or waiting for a manual download. There is no badge or
  marker: the prompt is the page's own.
- Downloads happen in the background; **installation happens only when the
  app quits** (or from "Restart to Update"). Every quit, including that one,
  asks first while a local chat is running on the computer, so an update never
  cuts a local turn off.
- **Required updates:** the server can name the oldest app it supports
  (`/api/version`, `YTIMESY_DESKTOP_MIN_VERSION`); an app below it shows a
  full-window "Update required" until it updates (quitting is never blocked, and
  an unreachable server changes nothing). See desktop-versioning.md.
- **An unsigned macOS build cannot install updates.** It still checks the feed
  and says "Updates need a signed build; download the new version from the
  website" with a Download button, instead of failing silently.
- **Gradual rollout:** add `stagingPercentage: 10` to the promoted
  `latest*.yml` files (then 50, then remove it).
- **Rollback:** promote the previous good version to the channel. The feed is
  authoritative (`allowDowngrade`), so every app on that channel installs it at
  its next quit. Apps that cannot start at all detect it themselves
  (`src/update-health.ts`): a version that started three times without
  staying up a minute checks the feed at once and offers the last good
  version's download page.

## Signing and notarization (credentials only you can add)

Without these the builds are unsigned: macOS needs right-click › Open the
first time and **cannot auto-update**; Windows shows SmartScreen. Add them as
**GitHub repository secrets** (Settings › Secrets and variables › Actions).
They never go in chat, files or ytimesy project secrets.

macOS (Apple Developer Program membership):

| Secret | What it is |
|---|---|
| `DESKTOP_MAC_CSC_LINK` | Your **Developer ID Application** certificate exported as `.p12`, base64-encoded (`base64 -i cert.p12`) |
| `DESKTOP_MAC_CSC_KEY_PASSWORD` | The password you gave the `.p12` export |
| `DESKTOP_APPLE_ID` | The Apple ID email of the developer account (notarization) |
| `DESKTOP_APPLE_APP_SPECIFIC_PASSWORD` | An app-specific password for that Apple ID (appleid.apple.com › Sign-In and Security) |
| `DESKTOP_APPLE_TEAM_ID` | Your 10-character Team ID (developer.apple.com › Membership) |

Windows:

| Secret | What it is |
|---|---|
| `DESKTOP_WIN_CSC_LINK` | Your code-signing certificate as `.pfx`, base64-encoded |
| `DESKTOP_WIN_CSC_KEY_PASSWORD` | The `.pfx` password |

Note: certificate authorities now issue Windows code-signing keys only on
hardware or cloud HSMs, so many new certificates cannot be exported as a
`.pfx`. If yours cannot, use Azure Trusted Signing instead; it needs a
different setup (electron-builder's `win.azureSignOptions` and
`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`), which is not
wired yet. Say which one you have and it will be.

## Where a packaged app keeps its data

The app name is `productName` (`ytimesy`), so the user-data folder is
`~/Library/Application Support/ytimesy` (macOS), `%APPDATA%\ytimesy`
(Windows) and `~/.config/ytimesy` (Linux). It holds the window state,
preferences, `local-chats.json` (keys sealed with the system keychain),
`update-health.json` and Chromium's data. Unpackaged runs (`pnpm start`) use
`ytimesy-desktop` (the package name). The macOS keychain item is
"ytimesy Safe Storage". A second copy with the same user-data folder quits at
once (single-instance lock); test copies pass `--user-data-dir=<folder>`.

Notarization: electron-builder 26 notarizes with `notarytool` when
`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` are all set (the
workflow's secrets above). It also accepts `APPLE_API_KEY`, `APPLE_API_KEY_ID`
and `APPLE_API_ISSUER`, or `APPLE_KEYCHAIN_PROFILE`; the workflow does not
pass those. Without a certificate the build is unsigned and the run's summary
says so.

## Ten-minute manual check (macOS and Windows)

Do this on a real Mac and a real Windows PC with the draft release's
installer, before publishing it. Write down anything that differs.

1. **Install** (1 min). macOS: open the `.dmg`, drag ytimesy to Applications,
   open it (unsigned: right-click › Open). Windows: run the setup `.exe`
   (unsigned: SmartScreen › More info › Run anyway). The window shows
   ytimesy.com; the tray (Windows, bottom right) or menu bar (macOS, top
   right) has the ytimesy icon.
2. **Sign in with GitHub** (1 min). Sign out if needed, click Continue with
   GitHub. The window says "Continue in your browser" and your default browser
   opens. Approve there; the browser says "You're signed in" and the app shows
   your projects. Repeat with **Google**.
3. **Email sign-in** (1 min). Sign out; sign in with email and password in the
   window. For a new address: sign up, enter the 6-digit code on the verify
   screen, and try "Resend code".
4. **This computer** (2 min). Settings › This computer (also File › This
   Computer…). "What this computer needs" shows Git and Claude Code as found,
   or "not found" with a working install link. Turn on "Run chats here", add a
   folder (the picker opens), and start a local chat with a model marked "on
   this computer": it runs, and its changes are committed on a `ytimesy/local-…`
   branch in that folder.
5. **Notifications** (1 min). Start a chat, switch to another app. When it
   finishes or needs you, a notification appears and the Dock icon gets a dot
   (macOS) or the taskbar button flashes (Windows). Clicking the notification
   brings ytimesy forward on that chat.
6. **Tray and quitting** (1 min). Windows: close the window while paired; the
   app stays in the tray (a one-time notification says so); click the tray icon
   to reopen. With a local chat running, choose Quit: it asks first.
7. **Launch at login** (1 min). Tray or File menu › Launch at Login. Sign out
   and back in to the computer: ytimesy starts in the tray or menu bar, without
   a window.
8. **Offline** (1 min). Turn Wi-Fi off and reload (View › Reload): "Can't
   reach ytimesy" counts down and retries; turn Wi-Fi on and it comes back by
   itself.
9. **Files** (30 s). Drag a file from Finder or Explorer onto the message box:
   it is attached. Paste a screenshot: attached too.
10. **Window and diagnostics** (30 s). Move and resize the window, quit,
    reopen: same place and size. Help › Copy Diagnostics, paste it somewhere:
    versions and states only, no folder names, keys or chat text.

## Verified on Linux (this repository's harnesses)

```sh
xvfb-run -a env HARNESS_DRIVE=1 node --import tsx packages/desktop/harness/local-serve.mts   # local chats end to end
xvfb-run -a node --import tsx packages/desktop/harness/sign-in-serve.mts                    # browser sign-in end to end
HARNESS_APP=<AppImage A> HARNESS_NEXT=<folder with AppImage B> \
  xvfb-run -a node --import tsx packages/desktop/harness/update-serve.mts                  # auto-update A → B
```

`HARNESS_APP=<packaged app>` runs the first two against a packaged build. On a
Mac: `HARNESS_DRIVE=1 HARNESS_MOCK_KEYCHAIN=1 HARNESS_PORT=<free> HARNESS_DEBUG_PORT=<free>
TMPDIR=/private/tmp/c HARNESS_APP=<…/ytimesy.app/Contents/MacOS/ytimesy> node --import tsx packages/desktop/harness/local-serve.mts`
(a short `TMPDIR`: tmux's socket path is limited to about 104 characters;
`HARNESS_MOCK_KEYCHAIN` avoids the Keychain prompt of an unattended run).

## The download link needs no bump

The site's Download button and the README link `https://ytimesy.com/download/mac`.
That address redirects to the DMG of the version the `desktop-stable` feed names
(`src/domain/desktop-latest.ts`, read at most every five minutes), so promoting
a release is what moves the link. There is no version constant to keep in step:
while the feed has never been readable, the address sends people to the
releases page.

## Beta nightly (off by default)

`.github/workflows/desktop-beta-nightly.yml` builds a signed, notarized macOS
installer from `main` and publishes it to its own update feed, the release
`desktop-beta-nightly`. Today it does nothing by itself: it has only a manual
trigger and its schedule is commented out.

**What it does.** One run: (1) the plan job reads the newest `desktop-v*` tag,
picks the version, and checks the gates; (2) if they pass, it calls
`desktop.yml` (the same build, helper builds, signing, notarization and smoke
tests as a tag, with the same secrets) with that version; (3) the publish job
uploads the installers, a per-version copy of the update file
(`nightly-<version>.latest-mac.yml`), and last `latest-mac.yml`, then records the
commit, the E2E run id and the build id in the release notes, and drops
installers beyond the newest 10 versions (a version a channel feed names is
kept). It refuses to publish an unsigned build.

**Version.** `<newest released>.nightly.<run number>.g<sha7>`, for example
`0.2.0-beta.9.nightly.412.g0cacfd7`. By semver order it is newer than
`0.2.0-beta.9` and every earlier nightly, older than `0.2.0-beta.10` and than
`0.2.0`. After a stable release the base is the next minor's `0.3.0-beta.0`.
It is tested (`tests/desktop-beta-nightly.test.ts`), including against the
`semver` package electron-updater uses.

**Gates.** It builds only when all hold, otherwise the run fails with the
reason: it runs on `main`; the `CI` workflow's `check` job is green on that
commit; the newest finished E2E run on main (its `e2e` job; pushes and the daily
10:00 UTC run) is green, and an older green run counts only when no file that
starts E2E changed since; main moved since the last nightly. `force` overrides
the E2E gate and the moved check, never CI. These gates add to, and do not
repeat, what already runs: `ci.yml` (tests, types), `e2e.yml` (the user
journeys: on every push to main and daily on macOS) and `nightly-qa.yml` (02:00
Pacific: the whole journey suite plus a real-agent run).

**Dry run.** `dry_run` (default true) runs only the plan on Linux and prints the
version, the feed name and each gate's decision. It builds, signs and uploads
nothing. Run the workflow with `dry_run` off for a real build.

**Turn the schedule on (owner).** In the workflow, remove the `#` from the
`schedule:` and `- cron: "0 */6 * * *"` lines (every 6 hours; it builds only
when main moved and the gates are green). Turn it off by putting them back.

**Who gets it.** Nobody. No installed app reads `desktop-beta-nightly` (the
app's channels are Stable and Beta). Builds there reach people only by a
promotion, and the Settings "Update channel" choice is a later change.

**Promote.** Always by a person:
- To Beta: Actions, Desktop, Run workflow, action `promote`, source
  `beta-nightly`, version `<the nightly version>`, channel `beta`. It copies that
  build's update file to `desktop-beta`, with URLs rewritten to the nightly
  release, so a promoted version must not be pruned (it is kept while the feed
  names it). A nightly build never goes to Stable by itself.
- To Stable: tag the same commit (it is recorded in the nightly's notes) as
  `desktop-v<x.y.z>` and follow the release steps above: the changelog section
  and the preflight are required as always, and the installers are rebuilt with
  that version, then published and promoted by hand. A Stable build is the same
  commit a nightly already ran, not the same bytes.

**Roll back.** Promote an earlier version to Beta (a nightly's saved update file
or a `desktop-v` release); the feed is authoritative. To stop offering nightlies
altogether, put the `schedule:` lines back and delete `latest-mac.yml` from the
`desktop-beta-nightly` release.

**Cost.** The repository is public, so macOS runner minutes are free
(`nightly-qa.yml` notes the same), but the organization has only 5 macOS jobs at
a time, shared with every pull request's desktop build. A run holds one Mac for
the build and smoke tests; every 6 hours, only when main moved.

**Safety.** The workflow writes to the `desktop-beta-nightly` release only (a
test asserts it names no other feed), reads no secret itself (the signing
secrets go to the called `desktop.yml` build, under the same names the tag flow
uses), is manual-only until the schedule lines are uncommented, and cannot
reach any installed app until a person promotes a build.

