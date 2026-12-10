# Update rehearsal on a Mac (before the first public release)

Proves, with real signed builds, that an installed ytimesy finds a newer version, offers it and becomes it. Not run yet: it needs two signed builds, which exist only after the Apple secrets are set (done 2026-12-09) and the Desktop workflow can be run (the workflow file must be on `main`; see desktop-release.md). macOS installs only updates signed with the same Developer ID as the installed app, so an unsigned or ad-hoc build cannot take part.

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
6. Expect, bottom right: **Update ready: ytimesy 0.2.0-beta.2** with Remind me later and Install now. Nothing shows while it downloads.
7. Press **Install now**. The app quits, installs and relaunches by itself. **ytimesy > About ytimesy** now says version `0.2.0-beta.2`.

## Variants to run

- **A chat is running:** start a local chat turn, then press Install now. Expect "A chat is still running here. Install when it finishes?"; choose it, then "Installing when your chat finishes"; the app restarts by itself when the turn ends. The chat is never cut off.
- **Remind me later:** the note hides; it stays hidden after a relaunch for 4 hours; the update still installs when you quit and reopen.
- **Up to date:** serve a feed whose `latest-mac.yml` names the installed version, choose Check for Updates…, expect "ytimesy is up to date. Version 0.2.0-beta.2."
- **Unreachable feed:** stop the server, choose Check for Updates…, expect "Could not check for updates."
- **Channel:** a `0.2.0-beta.N` build starts on Beta (Help > Updates shows Beta ticked); a plain release starts on Stable.
- **Rollback:** serve A's feed to B and confirm B installs A (the feed is authoritative, `allowDowngrade`).

## After

Delete `~/Applications/ytimesy.app` and the feed folder. Nothing here touches production: the feed is local, and the real `desktop-beta` feed is only changed by the `promote` action.
