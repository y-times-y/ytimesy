/**
 * The Codex CLI version our ChatGPT-subscription requests identify as (the
 * model catalog is versioned by it) and that native-Codex evaluations install.
 */
export const PINNED_CODEX_CLI_VERSION = "0.177.3";

export function pinnedCodexInstallCommand(): string {
	return `curl -fsSL https://chatgpt.com/codex/install.sh | sh -s -- --release ${PINNED_CODEX_CLI_VERSION}`;
}

/**
 * The Claude Agent SDK that Claude Code chats run on the chat's VM. The SDK
 * starts the Claude Code build bundled with its release: 0.3.358, say, bundles
 * Claude Code 2.1.358. A build must know every model the route lists: 0.3.321
 * did not know Opus 5.6 and Sonnet 5.6 (first in 2.1.354) and gave them a 200K
 * window instead of 1M (verified on 2026-12-31 against a mock Anthropic API,
 * docs/claude-sdk-images.md). Installed under /opt (root owned, readable by every user, so a
 * read-only helper running as the reader user can run it too); auto-updates
 * stay off so a turn never changes version under itself.
 */
export const PINNED_CLAUDE_AGENT_SDK_VERSION = "0.3.358";
/**
 * The Claude Code build that SDK bundles (0.3.N bundles 2.1.N). Every Claude
 * Code model's minimum (cli-model-requirements.ts) must be at most this
 * (client-version-minimums.test.ts).
 */
export const PINNED_CLAUDE_CODE_VERSION = "2.1.358";
export const CLAUDE_AGENT_SDK_PREFIX = `/opt/ytimesy-claude-agent-sdk/${PINNED_CLAUDE_AGENT_SDK_VERSION}`;
const SDK_PACKAGES = `${CLAUDE_AGENT_SDK_PREFIX}/node_modules/@anthropic-ai`;
/** The SDK's entry module, which the runner imports by path. */
export const CLAUDE_AGENT_SDK_MODULE = `${SDK_PACKAGES}/claude-agent-sdk/sdk.mjs`;
/** The Claude Code build the SDK starts on the VM's platform (linux-x64, glibc). */
export const CLAUDE_AGENT_SDK_CLAUDE_BINARY = `${SDK_PACKAGES}/claude-agent-sdk-linux-x64/claude`;

/**
 * Installs the pinned SDK unless it is there: as root in the tools image
 * (scripts/build-tools-snapshot.ts), through passwordless sudo on a VM
 * booted from an older image (the first Claude Code turn). Idempotent and
 * serialized, so parallel turns on one VM install it once.
 */
export function claudeAgentSdkInstallScript(asRoot: boolean): string {
	const sudo = asRoot ? "" : "sudo -n ";
	return `set -eu
if [ ! -f ${CLAUDE_AGENT_SDK_MODULE} ] || [ ! -x ${CLAUDE_AGENT_SDK_CLAUDE_BINARY} ]; then
  ${sudo}mkdir -p /opt/ytimesy-claude-agent-sdk
  (
    # The detached caller bounds installation; do not fail a second chat
    # merely because the first download takes more than five minutes.
    flock 9
    if [ ! -f ${CLAUDE_AGENT_SDK_MODULE} ] || [ ! -x ${CLAUDE_AGENT_SDK_CLAUDE_BINARY} ]; then
      ${sudo}rm -rf ${CLAUDE_AGENT_SDK_PREFIX}.tmp
      ${sudo}mkdir -p ${CLAUDE_AGENT_SDK_PREFIX}.tmp
      ${sudo}env npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false npm install --loglevel=error --prefer-online --registry=https://registry.npmjs.org --no-save --prefix ${CLAUDE_AGENT_SDK_PREFIX}.tmp @anthropic-ai/claude-agent-sdk@${PINNED_CLAUDE_AGENT_SDK_VERSION} >/dev/null
      # The read-only helper runs it as another user: readable and runnable by all.
      ${sudo}chmod -R a+rX ${CLAUDE_AGENT_SDK_PREFIX}.tmp
      ${sudo}rm -rf ${CLAUDE_AGENT_SDK_PREFIX}
      ${sudo}mv ${CLAUDE_AGENT_SDK_PREFIX}.tmp ${CLAUDE_AGENT_SDK_PREFIX}
    fi
  ) 9>/tmp/ytimesy-claude-agent-sdk-install.lock
fi
${CLAUDE_AGENT_SDK_CLAUDE_BINARY} --version >/dev/null`;
}

/**
 * The oldest SDK a machine may still run a turn on while the pinned one is
 * installed behind it (services/claude-agent-sdk.ts): the runner script was
 * checked on it (docs/claude-sdk-images.md). Raise it with a runner change
 * that needs a newer one.
 */
export const OLDEST_USABLE_CLAUDE_AGENT_SDK_VERSION = "0.3.321";
/** Where the versions are, one folder each. */
export const CLAUDE_AGENT_SDK_ROOT = "/opt/ytimesy-claude-agent-sdk";

/** The entry module of the SDK in one version's folder. */
export function claudeAgentSdkModuleIn(prefix: string) {
	return `${prefix}/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs`;
}

/** The Claude Code build in one version's folder. */
export function claudeAgentSdkBinaryIn(prefix: string) {
	return `${prefix}/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude`;
}

/**
 * The same SDK on a runner box (infra/claude-runner-box). Its service user has
 * no sudo and /opt belongs to root, so a pin newer than the box is installed
 * under that user's home. A box whose first-boot setup already put this
 * version in /opt only links to it.
 */
export function claudeAgentSdkOnBox(home: string) {
	if (!/^\/[\w./-]+$/.test(home)) throw new Error("Invalid runner box home.");
	const root = `${home}/.ytimesy/claude-agent-sdk`;
	const prefix = `${root}/${PINNED_CLAUDE_AGENT_SDK_VERSION}`;
	const packages = `${prefix}/node_modules/@anthropic-ai`;
	const module = `${packages}/claude-agent-sdk/sdk.mjs`;
	const binary = `${packages}/claude-agent-sdk-linux-x64/claude`;
	return {
		root,
		module,
		binary,
		installScript: `set -eu
mkdir -p ${root}
(
  flock 9
  if [ ! -f ${module} ] || [ ! -x ${binary} ]; then
    rm -rf ${prefix} ${prefix}.tmp
    if [ -f ${CLAUDE_AGENT_SDK_MODULE} ] && [ -x ${CLAUDE_AGENT_SDK_CLAUDE_BINARY} ]; then
      ln -s ${CLAUDE_AGENT_SDK_PREFIX} ${prefix}
    else
      mkdir -p ${prefix}.tmp
      env npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false npm install --loglevel=error --prefer-online --registry=https://registry.npmjs.org --no-save --prefix ${prefix}.tmp @anthropic-ai/claude-agent-sdk@${PINNED_CLAUDE_AGENT_SDK_VERSION} >/dev/null
      mv ${prefix}.tmp ${prefix}
    fi
  fi
) 9>${root}/install.lock
${binary} --version >/dev/null`,
	};
}
