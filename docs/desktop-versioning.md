# Desktop app versioning

How versions of the ytimesy desktop app are named, released, checked and
retired. The release procedure itself is in [desktop-release.md](desktop-release.md);
what changed in each version is in [packages/desktop/CHANGELOG.md](../packages/desktop/CHANGELOG.md).

## The scheme

Semantic versions: `MAJOR.MINOR.PATCH`, with an optional pre-release after a
hyphen (`0.2.0-beta.1`).

- **MAJOR**: not used before 1.0. After it: a change that makes older apps
  unable to work with the server, or a data change that cannot be undone.
- **MINOR**: a new feature or a visible change of the app (a new tab, a new
  kind of chat). While the major is 0, a minor can also carry a change that
  older apps cannot follow; the minimum version (below) says so.
- **PATCH**: a fix only.
- **Pre-release** (`-beta.N`, `-rc.N`): a version not yet promoted to Stable.
  Only the Beta channel gets it.

The first public line is a Beta: `0.2.0-beta.1`, `0.2.0-beta.2`, and so on.
When a beta has been used for long enough with no problem, the same code is
released as `0.2.0` and promoted to Stable. The next work goes on as
`0.3.0-beta.1`.

The number lives in one place: a **tag**. Tag `desktop-v0.2.0-beta.1` and the
release workflow stamps `0.2.0-beta.1` into `packages/desktop/package.json`
for that build (the "Version from the tag" step), so the app reports it
(`app.getVersion()`), the installers carry it in their names and the update
files (`latest*.yml`) name it. The `version` in the repository's
`package.json` stays a development placeholder; never edit it for a release.

## Channels

- **Stable**: only releases without a pre-release part. The default.
- **Beta**: every release, pre-releases included (Help > Updates > Beta).
  A build starts on the channel its version implies until the person picks one: a pre-release (`0.2.0-beta.1`) starts on Beta, so the first public beta finds its own updates; a release starts on Stable. The choice is saved only when made in Help > Updates.

The Beta nightly (`desktop-beta-nightly`, [desktop-release.md](desktop-release.md#beta-nightly-off-by-default)) is a build feed that no app follows; a person promotes one of its builds to Beta.

A channel is a GitHub release that holds one set of update files
(`desktop-stable`, `desktop-beta`). **Promote** (the Desktop workflow's `promote`
action) copies a published version's update files there, so choosing what each
channel serves is a deliberate step, and rolling back is promoting an older
version. A beta app that is later promoted to a stable release of the same
numbers updates to it (`0.2.0` is newer than `0.2.0-beta.1`). Staged rollout:
`stagingPercentage` in the promoted `latest*.yml` (see desktop-release.md).

## The shell and the web app

The window is the live web app (`https://ytimesy.com`). A new desktop version is
for the **shell**: the main process, the preload bridge, local chats and
packaging. A change to the web app reaches every installed app with a web deploy
and needs no new version.

So a desktop version number says what the shell can do, not what the page looks
like. When a web change needs a newer shell, the web app must keep working with
the older shells for as long as the oldest supported one needs (below), and
features that need a newer shell check the bridge (`window.ytimesyDesktop.<name>`
is absent in an older shell; the page never assumes it).

Order of a release that needs both: **deploy the web app first**, then publish
the desktop version.

## Compatibility with the server: the minimum supported version

The server names the oldest app it still supports, and the latest version of
each channel, at `GET /api/version`:

```json
{ "build": "…", "minDesktopVersion": "0.2.0", "latestStable": "0.2.0", "latestBeta": "0.3.0-beta.1" }
```

They come from settings on the web Worker (and the AWS origin):
`YTIMESY_DESKTOP_MIN_VERSION`, `YTIMESY_DESKTOP_LATEST_STABLE`,
`YTIMESY_DESKTOP_LATEST_BETA`. A value that is not a version counts as unset.
**Unset (the default) means no minimum**: nobody is ever asked to update.

The app asks at start and with every update check (every four hours):

- Below the minimum: the page shows a full-window **Update required** screen
  with **Update now** (it downloads the channel's latest and installs it; with a
  local chat running it waits for the chat to end instead of cutting it off).
  It cannot be put off, but **quitting is never blocked**, and the screen is
  part of the page only: the menu and tray still work.
- An unsigned macOS build cannot install updates, so the same screen says
  "Updates need a signed build; download the new version from the website" and
  its button opens the website.
- Fail open: the server being down, slow or answering something unreadable
  changes nothing. An app that was already told it is below the minimum stays
  required until a later answer says otherwise.

Raise the minimum only when the old shell cannot work with the server any more
(a protocol change, a security fix) and the new version is already published to
the channel; lower or clear it to release everyone. The app's own floor,
`MINIMUM_VERSION` in `packages/desktop/src/updates.ts`, is separate: no feed
can take an app below it, a rollback included.

## Compatibility with the hub protocol

A computer's app talks to the DeviceHub over one WebSocket
(`src/domain/device-hub-protocol.ts`). The rule is **additive only**:

- New frames and new ops are added; an existing one is never changed in meaning.
- The hub says which ops it relays in `hello_ack.ops`. An hub without `ops`
  relays the chat reads only (an older hub). An app must not send an op the hub
  did not list, and the hub refuses an op it does not know.
- A new app against an old hub works with the old set; an old app against a new
  hub sees only the frames it knows. A change that cannot be made additively
  needs a new minimum desktop version first, then the hub change.

## What each kind of change needs

| Change | Version bump | Release | Minimum |
|---|---|---|---|
| Web app only | none | web deploy | unchanged |
| Shell fix | patch | tag, beta, then stable | unchanged |
| New shell feature | minor | tag, beta, then stable | unchanged |
| Shell must be newer for the server | minor | publish and promote first | raise it after most apps have updated |
| Security fix in the shell | patch | promote, then stable | raise it |

## Showing the version

- **About ytimesy** (macOS app menu): the version and the build.
- **Settings > This computer**: `ytimesy 0.2.0-beta.1 (beta, a1b2c3d)` with a
  Copy button (the version, the channel the app follows and the short commit the
  build came from; the commit is stamped at build time from `GITHUB_SHA` or the
  checkout).
- **Help > ytimesy ...**: the same line, copied on click.
- **Help > Diagnostics**: `0.2.0-beta.1 (a1b2c3d)` first.
