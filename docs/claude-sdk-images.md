# Claude SDK image maintenance

The production SDK is pinned in `src/domain/guest-cli-pin.ts`, not auto-updated inside running agents. SDK 0.3.N bundles Claude Code 2.1.N. We move the pin ourselves when a new Claude model launches.

## Launch day: a new Claude model

1. **Find the release.** The first Claude Code that knows the model is in "Version history" at code.claude.com/docs/en/model-config. `npm view @anthropic-ai/claude-agent-sdk version claudeCodeVersion` shows the newest SDK and its Claude Code. It must be that version or later.
2. **Move the pin** in `src/domain/guest-cli-pin.ts`, both lines: `PINNED_CLAUDE_AGENT_SDK_VERSION` and `PINNED_CLAUDE_CODE_VERSION`.
3. **List the model** in `src/domain/claude-code-route.ts` and `src/domain/model-registry.ts` (its real context window), if it is not there. Set its first version in `CLAUDE_CODE_MODEL_KNOWN_SINCE` (`src/domain/cli-model-requirements.ts`).
4. **Build the tools image** from the live one, with the pin already moved. It prints the new id last:

   ```sh
   YTIMESY_TOOLS_SNAPSHOT_ID=<snapshotId in scripts/production-tools-image.ts> \
     node --env-file=.env --import tsx scripts/build-tools-snapshot.ts --refresh-sdk
   ```

5. **Verify it** on a fresh machine. It must say "knows every listed model" twice:

   ```sh
   node --env-file=.env --import tsx scripts/build-tools-snapshot.ts --verify <new id>
   ```

6. **Record it** in `scripts/production-tools-image.ts`: the id and the SDK version. Do not delete the old image; its id stays in that file's git history for a rollback.
7. **Run the targeted tests:**

   ```sh
   pnpm exec vitest run src/domain/client-version-minimums.test.ts src/domain/guest-cli-pin.test.ts \
     src/domain/claude-code-version.test.ts src/domain/claude-code-stream.test.ts \
     src/server/services/claude-agent-sdk src/server/services/claude-code-runner.test.ts \
     tests/production-settings.test.ts
   ```

   On a Mac, "serializes concurrent guest launches" fails: it needs Linux's `flock`. CI runs it.

8. **Merge on green CI, then deploy**: Actions > Production deploy (docs/github-deploy.md). It refuses a pin without its image.
9. **Send one real message** on the new model in a new cloud thread, and one in an older thread on the model it already used. Both answer; the older one starts without a wait. An older thread that switches to the new model waits once for the install.
10. **Open the context ring** on the new model: the window is the model's own (1M, not 200K). If it is 200K, that Claude Code does not know the model: go back to step 1.

A build that does not know a model gives it a 200K window. 0.3.321 did that to Opus 5.6 and Sonnet 5.6, which are first known in Claude Code 2.1.354. Two checks stop a repeat: `client-version-minimums.test.ts` fails when a listed model has no recorded first version, or one newer than the pin, and the image build looks for every listed model id in the bundled executable.

### 0.3.321 to 0.3.358 (2026-12-31)

Our runner script ran on both releases against a local scripted model API and MCP server (no paid calls):

- Same endpoints, all on the edge proxy's list: `POST /v1/messages` and `POST /v1/messages/count_tokens`, both with `?beta=true`. Same request headers and Bearer login, same offered tools.
- Streaming, tool calls, the message hook, resume, a stop in the middle of a tool call followed by a resume, and the context reading all work. A session written by 0.3.321 resumes on 0.3.358.
- **Summarizing starts earlier for 1M models.** The new build keeps the 1M window but compacts at about 367K tokens by default (0.3.321: about 967K for the models it knew). `get_context_usage` then reports 400000 as `maxTokens`; the context card shows the model's own window, and 367K as the summarizing point.
- The default output limit for Opus 5.6 goes from 32,000 to 128,000 tokens.

## New machines

`scripts/production-tools-image.ts` records the matching private, clean tools snapshot. Production deployment uses that image even if an older `YTIMESY_TOOLS_SNAPSHOT_ID` remains in an operator's environment. Changing the SDK pin without updating this verified image makes deployment fail rather than silently shipping an old base image.

The verified snapshot is `sh-5343da48b30d4434afa08898fadf7ec1` (the one before, for rollback: `sh-12db89b56a6044e895fddd638ed4f946`). It was built from the previous clean tools image, never from a user's chat machine. A fresh copy successfully imported the SDK and ran its executable as both the Builder user and `ytimesy-reader`. Temporary build/verification machines were deleted. The old image is retained for rollback.

```sh
node --import tsx scripts/build-tools-snapshot.ts --refresh-sdk
node --import tsx scripts/build-tools-snapshot.ts --verify <new-snapshot-id>
```

The refresh command requires the previous clean `YTIMESY_TOOLS_SNAPSHOT_ID`, accepts only private `ytimesy-tools-*` sources, and only updates the SDK. It does not upgrade unrelated compilers, Node, or project dependencies. The recipe hash includes the source image and SDK installation recipe.

An old snapshot's cached npm metadata may not contain a newly released SDK. Installation revalidates metadata against the official npm registry (`--prefer-online --registry=https://registry.npmjs.org`) while npm can still reuse downloaded package contents. Preferring offline metadata caused a real `ETARGET` on the old tools image during validation; that failed build was removed and the corrected build passed.

## First Claude turn after a new pin

A machine without the pinned release does not make the person wait for the download (21 s on 2026-12-31) when it has an older one that is right for the chosen model. `chooseSdkScript` (`src/server/services/claude-agent-sdk.ts`) decides in the one command that checked the SDK before:

- The turn runs on the newest older release there, if its Claude Code knows the model (`cli-model-requirements.ts`) and it is not older than `OLDEST_USABLE_CLAUDE_AGENT_SDK_VERSION`. The pinned one is installed behind it. A release newer than the pin is never used.
- A later turn finds the pinned one and switches. A turn's release is written in its folder, so a turn never changes release, also when it starts Claude Code again.
- The install adds a folder beside the others and changes none of them, so nothing running is touched.
- When no release there is right for the model (the new model itself, on launch day), the turn waits for the install as before.
- A background install that fails is logged with its exit code on the next turn and tried again after an hour; the turns go on.

Runner boxes cannot use `/opt` (root owned; the service user has no sudo and runs with `NoNewPrivileges`), so there it goes under the service user's home, `~/.ytimesy/claude-agent-sdk/<version>`: 18.5 s and 386 MB, once per box. A box set up with that version in `/opt` only links to it. Checked on a temporary machine with the same user and restriction, where the `/opt` install fails.

## Existing project machines

```sh
node --import tsx scripts/refresh-workspace-sdk.ts --session <owned-chat-id>
node --import tsx scripts/refresh-workspace-sdk.ts --session <owned-chat-id> --apply --refresh-templates
```

The default is inventory-only. Add `--vm <machine-id>` to inventory or retry one machine without waking machines already verified; ownership and purpose checks still apply. Apply mode:

- Restricts maintenance to the named chat owner's database-bound workspace machines with `ytimesy-workspace` metadata. Other users' machines, relay services and unrelated/unbound machines are excluded.
- Uses normal infrastructure admission before resuming a machine and during setup. It does not disable quotas or replace runtime caps manually.
- Installs the pinned SDK alongside old releases; running Claude processes keep their original executable.
- Runs machines sequentially to avoid a burst of cold-start requests. SDK-only probes and journaled installer operations have bounded transient retries; model inference and user commands are not retried by this maintenance.
- Keeps idle policies intact and never force-pauses a machine a user might have opened during maintenance.
- Optionally refreshes private project template snapshots after successful installation. It refuses sources used as chat machines or being rebuilt. Updating the workspace pointer is owner-scoped and compare-and-swap fenced; the previous snapshot stays available.
- Reports missing/retired VM bindings without recreating them. Those are recovered through the existing lifecycle when the chat is resumed.

Both production Workers' boot-image setting was updated to the verified image on 2026-11-09. The turn-recovery application fixes and image pin then shipped in build `18e920b47843-mw9w8pux`; production preflight and the home-page, web-version and edge-health smoke checks passed. Existing projects use their own templates, so those also need the maintenance command; changing only the shared base image is insufficient. Fleet maintenance completion is reported separately from application deployment.
