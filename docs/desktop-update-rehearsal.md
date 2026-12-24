# Update rehearsal on a Mac

## On throwaway Macs (use this one)

```sh
gh workflow run desktop.yml --ref main -f action=rehearse -f run_id=<run> -f commit=<full commit>
```

Takes the signed build of a Desktop run (a tag's run, or `build`), lets the real
0.2.0-beta.10 update to it with the app's own updater and the system's installer, on an Apple silicon and an
Intel runner, and writes a table of times after the click to the run's summary
(`packages/desktop/smoke/mac-update.mts`). It also runs a Rosetta start, an update
from the new build to itself and a rollback, and checks which zip each took. It
refuses a run that is not this repository's or built another commit. It builds,
signs and publishes nothing.

Do not rehearse as the user who has ytimesy installed: the installer's folder
(`~/Library/Caches/com.ytimesy.desktop.ShipIt`), its launchd job and the download
cache are named by the app, so a second copy shares them. The script refuses there.

## What a person has is kept (before every release, on any Mac)

The rehearsal above times the update; it does not look at chats. This check runs the released app and the next one on one profile of its own, against the local stack: the sign-in, two chats with every message once, a message waiting behind a turn that is cut off by a kill, a mod and a setting are there in the new version, and again after going back.

1. Unpack both signed zips with `ditto -xk`, each into its own new folder. Never `/Applications`.
2. Build the sources (`YTIMESY_TARGET=cloudflare pnpm build`, then `pnpm build` in `packages/desktop`).
3. `E2E_SET=all E2E_UPDATE_FROM=<old>/ytimesy.app E2E_UPDATE_TO=<new>/ytimesy.app pnpm e2e:desktop update-keeps-profile`. The windows show. The apps use a mock keychain and Library folders of their own, and never update themselves.
4. Afterwards `lsregister -u` both copies and delete them, so macOS does not open `ytimesy://` links with one.

## By hand, on a second Mac or another user account

Proves, with real signed builds, that an installed ytimesy finds a newer version, offers it and becomes it. It needs two signed builds, which exist only after the Apple secrets are set (done 2026-12-09) and the Desktop workflow can be run (the workflow file must be on `main`; see desktop-release.md). macOS installs only updates signed with the same Developer ID as the installed app, so an unsigned or ad-hoc build cannot take part.

The test uses the workflow's own signing (the repository secrets). It never needs the certificate on the tester's Mac.

## What you need

- Two builds of the same code line, signed and notarized by the workflow: A = `0.2.0-beta.1` and B = `0.2.0-beta.2`. Get each from the Desktop workflow (a `desktop-v<version>` tag makes a draft release with the `.dmg` and `.zip`; or Actions > Desktop > Run workflow > `build` for artifacts only; for B tag `desktop-v0.2.0-beta.2` from a later commit, or use the build action with the version override the workflow documents).
- A Mac with a user-writable Applications folder (`~/Applications`) so the updater can replace the app in place.

## Steps

1. Install A: open its `.dmg`, copy `ytimesy.app` to `~/Applications`. First run: it must open with no Gatekeeper warning (notarized).
2. Check both builds: `codesign --verify --deep --strict --verbose=2 <app>`, `spctl -a -vv <app>` (expect "accepted, source=Notarized Developer ID") and `xcrun stapler validate <app>`.
3. Make a local feed folder `feed/` holding B's `latest-mac.yml` and B's `.zip` in `feed/files/`. Make the URLs in `latest-mac.yml` absolute: `sed -E -i '' 's#^([[:space:]]*-?[[:space:]]*url: )([^h][^ ]*)$#\1http://127.0.0.1:5299/files/\2#; s#^(path: )([^h][^ ]*)$#\1http://127.0.0.1:5299/files/\2#' feed/latest-mac.yml`.
4. Serve it: `cd feed && python3 -m http.server 5299 --bind 127.0.0.1`.
5. Start A pointed at that feed: `open -n ~/Applications/ytimesy.app --env YTIMESY_UPDATE_URL=http://127.0.0.1:5299`. The app checks about 30 seconds after launch, or choose **ytimesy > Check for Updates…** at once.
6. Expect, bottom right: **Update ready: ytimesy 0.2.0-beta.2** with Remind me later and Restart to update. Nothing shows while it downloads.
7. Press **Restart to update**. The app quits, installs and relaunches by itself. **ytimesy > About ytimesy** now says version `0.2.0-beta.2`.

## Variants to run

- **A chat is running:** start a local chat turn, then press Restart to update. Expect "A chat is still running here. Update when it finishes?"; choose it, then "Updating when your chat finishes"; the app restarts by itself when the turn ends. The chat is never cut off.
- **Remind me later:** the note hides; it stays hidden after a relaunch for 4 hours; the update still installs when you quit and reopen.
- **Up to date:** serve a feed whose `latest-mac.yml` names the installed version, choose Check for Updates…, expect "ytimesy is up to date. Version 0.2.0-beta.2."
- **Unreachable feed:** stop the server, choose Check for Updates…, expect "Could not check for updates."
- **Channel:** a `0.2.0-beta.N` build starts on Beta (Help > Updates shows Beta ticked); a plain release starts on Stable.
- **Rollback:** serve A's feed to B and confirm B installs A (the feed is authoritative, `allowDowngrade`).

## After

Delete `~/Applications/ytimesy.app` and the feed folder. Nothing here touches production: the feed is local, and the real `desktop-beta` feed is only changed by the `promote` action.
