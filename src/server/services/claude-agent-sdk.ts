import { createHash } from "node:crypto";
import { ClaudeCodeRunFailure } from "#/domain/api-turn-failure";
import {
	CLAUDE_CODE_MODEL_KNOWN_SINCE,
	CLAUDE_CODE_MODEL_MINIMUMS,
} from "#/domain/cli-model-requirements";
import { compareVersions } from "#/domain/cli-tools";
import {
	CLAUDE_AGENT_SDK_CLAUDE_BINARY,
	CLAUDE_AGENT_SDK_MODULE,
	CLAUDE_AGENT_SDK_ROOT,
	claudeAgentSdkBinaryIn,
	claudeAgentSdkInstallScript,
	claudeAgentSdkModuleIn,
	claudeAgentSdkOnBox,
	OLDEST_USABLE_CLAUDE_AGENT_SDK_VERSION,
	PINNED_CLAUDE_AGENT_SDK_VERSION,
} from "#/domain/guest-cli-pin";
import { STEP_BUDGET_MS } from "#/domain/model-workflow";
import { posixShellQuoted as quote } from "#/domain/posix-command";
import { redactSecretValues } from "#/domain/project-secret";
import { redactSecrets } from "#/domain/redact-secrets";
import { providerTimeoutError } from "../adapters/freestyle/bounded-fetch";
import { runDetachedCommand } from "../adapters/freestyle/detached-command";
import { retryTransientProviderFailure } from "../adapters/freestyle/provider-retry";
import { ResumeLater } from "../adapters/resumable-commands";
import type { ClaudeCodeShell } from "./claude-code-runner";

/** Checks the executable too: an interrupted npm install can leave only the module. */
export const CLAUDE_AGENT_SDK_READY_SCRIPT = readyScript(
	CLAUDE_AGENT_SDK_MODULE,
	CLAUDE_AGENT_SDK_CLAUDE_BINARY,
);
function readyScript(module: string, binary: string) {
	return `if [ -f ${module} ] && [ -x ${binary} ]; then
  ${binary} --version >/dev/null
else
  exit 78
fi`;
}

/** The SDK that bundles a Claude Code build (0.3.N bundles 2.1.N). */
function sdkBundling(claudeCode: string) {
	const patch = /^2\.1\.(\d+)$/.exec(claudeCode)?.[1];
	return patch ? `0.3.${patch}` : null;
}

/**
 * The oldest SDK a turn on this model may run on: its Claude Code starts the
 * model and gives it its own window. Null when that is not recorded: the turn
 * then waits for the pinned one.
 */
export function oldestSdkForModel(modelId: string): string | null {
	const known = CLAUDE_CODE_MODEL_KNOWN_SINCE[modelId];
	if (!known) return null;
	const starts = CLAUDE_CODE_MODEL_MINIMUMS[modelId];
	let oldest = OLDEST_USABLE_CLAUDE_AGENT_SDK_VERSION;
	for (const version of [known, starts]) {
		if (!version || version === "unknown") continue;
		const sdk = sdkBundling(version);
		if (!sdk) return null;
		if ((compareVersions(sdk, oldest) ?? 0) > 0) oldest = sdk;
	}
	return oldest;
}

/** A failed background install is tried again after this long, not on every turn. */
const BACKGROUND_RETRY_MINUTES = 60;

/**
 * One command that decides which SDK on the machine a turn runs on, and
 * records it in the turn's folder: a turn stays on the version it started
 * with. Prints nothing for the pinned one. When that is missing, prints the
 * folder of the newest older one from `oldest` up and installs the pinned one
 * behind the turn, for a later turn. Exits 78 when the turn has to wait for
 * the install. It never removes or changes a version that is there.
 */
export function chooseSdkScript(input: {
	/** Folders that hold one folder per version; the first is where the pinned one goes. */
	readonly roots: readonly string[];
	readonly pinned: string;
	readonly oldest: string | null;
	readonly turnDirectory: string;
	readonly installScript: string;
	/** Where the background install writes, without the ending. */
	readonly log: string;
}) {
	const pinned = `${input.roots[0]}/${input.pinned}`;
	const record = quote(`${input.turnDirectory}/sdk`);
	const status = quote(`${input.log}.status`);
	const older = input.oldest
		? `
older_first() { [ "$(printf '%s\\n%s\\n' "$1" "$2" | sort -V | head -n 1)" = "$1" ]; }
for v in $(ls ${input.roots.map(quote).join(" ")} 2>/dev/null | grep -E '^0.3.[0-9]{1,6}$' | sort -rV | uniq); do
  older_first ${quote(input.oldest)} "$v" && older_first "$v" ${quote(input.pinned)} || continue
  for r in ${input.roots.map(quote).join(" ")}; do
    usable "$r/$v" || continue
    use "$r/$v"
    printf '%s\\n' "$r/$v"
    failed=$(cat ${status} 2>/dev/null || :)
    if [ -n "$failed" ] && [ "$failed" != 0 ]; then printf 'failed %s\\n' "$failed"; fi
    if [ -z "$(find ${status} -mmin -${BACKGROUND_RETRY_MINUTES} 2>/dev/null)" ]; then
      setsid nohup bash -c ${quote(`(${input.installScript}
) >"$1.log" 2>&1; echo $? >"$1.status"`)} _ ${quote(input.log)} </dev/null >/dev/null 2>&1 &
    fi
    exit 0
  done
done`
		: "";
	return `usable() { [ -f "${claudeAgentSdkModuleIn("$1")}" ] && [ -x "${claudeAgentSdkBinaryIn("$1")}" ] && "${claudeAgentSdkBinaryIn("$1")}" --version >/dev/null 2>&1; }
use() { mkdir -p ${quote(input.turnDirectory)} && printf '%s' "$1" > ${record}; }
kept=$(cat ${record} 2>/dev/null || :)
if [ -n "$kept" ] && [ "$kept" != ${quote(pinned)} ] && usable "$kept"; then printf '%s\\n' "$kept"; exit 0; fi
if [ -f ${quote(claudeAgentSdkModuleIn(pinned))} ] && [ -x ${quote(claudeAgentSdkBinaryIn(pinned))} ]; then
  ${quote(claudeAgentSdkBinaryIn(pinned))} --version >/dev/null || exit
  use ${quote(pinned)}
  exit 0
fi${older}
exit 78`;
}

/** The folder the machine printed, when it is a version in one of ours. */
function printedPrefix(stdout: string, roots: readonly string[]) {
	const prefix = stdout.split("\n")[0]?.trim() ?? "";
	return roots.some(
		(root) =>
			prefix.startsWith(`${root}/`) &&
			/^0\.3\.\d{1,6}$/.test(prefix.slice(root.length + 1)),
	)
		? prefix
		: null;
}

/**
 * First-use downloads outlive a short exec connection and may span model steps.
 * The turn/version identity reattaches after resets; the install's existing flock
 * serializes concurrent users of one machine. No model is launched until ready.
 *
 * With `older`, a machine that still lacks the pinned release runs this turn
 * on the version it has when that one is right for the model, and gets the
 * pinned one in the background (chooseSdkScript): no one waits for a download.
 */
export async function ensureClaudeAgentSdk(input: {
	readonly shell: ClaudeCodeShell;
	readonly turnId: string;
	readonly deadline: number;
	readonly signal: AbortSignal;
	readonly redact: () => readonly string[];
	readonly sleep?: (ms: number) => Promise<void>;
	/** Set on a runner box: its service user's home, the only place it can install to. */
	readonly boxHome?: string;
	/** The turn may run on an older version that is right for this model. */
	readonly older?: { readonly modelId: string; readonly turnDirectory: string };
}): Promise<{ readonly module: string } | "pending"> {
	input.signal.throwIfAborted();
	// Only SDK probes, journaled installer launch and status reads are safe
	// here. A cold VM can return no exit status; never retry model or user work.
	const shell: ClaudeCodeShell = (command, timeout) =>
		retryTransientProviderFailure(async () => {
			input.signal.throwIfAborted();
			const result = await input.shell(command, timeout);
			if (result.exitCode === 124)
				throw providerTimeoutError("claude-sdk-setup");
			return result;
		});
	const box = input.boxHome ? claudeAgentSdkOnBox(input.boxHome) : null;
	const pinned = { module: box?.module ?? CLAUDE_AGENT_SDK_MODULE };
	const installScript =
		box?.installScript ?? claudeAgentSdkInstallScript(false);
	const roots = box
		? [box.root, CLAUDE_AGENT_SDK_ROOT]
		: [CLAUDE_AGENT_SDK_ROOT];
	const ready = await shell(
		input.older
			? chooseSdkScript({
					roots,
					pinned: PINNED_CLAUDE_AGENT_SDK_VERSION,
					oldest: oldestSdkForModel(input.older.modelId),
					turnDirectory: input.older.turnDirectory,
					installScript,
					log: `/tmp/ytimesy-claude-agent-sdk-${PINNED_CLAUDE_AGENT_SDK_VERSION}`,
				})
			: box
				? readyScript(box.module, box.binary)
				: CLAUDE_AGENT_SDK_READY_SCRIPT,
		30_000,
	);
	if (ready.exitCode === 0) {
		if (!input.older || !ready.stdout.trim()) return pinned;
		const prefix = printedPrefix(ready.stdout, roots);
		if (prefix) {
			const failed = /^failed (\d+)$/m.exec(ready.stdout)?.[1];
			console.warn("Claude turn runs on an older SDK than the pinned one", {
				version: prefix.slice(prefix.lastIndexOf("/") + 1),
				pinned: PINNED_CLAUDE_AGENT_SDK_VERSION,
				...(failed ? { backgroundInstallExitCode: Number(failed) } : {}),
			});
			return { module: claudeAgentSdkModuleIn(prefix) };
		}
	}
	const id = createHash("sha256")
		.update(`claude-sdk:${PINNED_CLAUDE_AGENT_SDK_VERSION}:${input.turnId}`)
		.digest("hex");
	try {
		const result = await runDetachedCommand(
			async (command) => {
				input.signal.throwIfAborted();
				return shell(command, 30_000);
			},
			id,
			["bash", "-c", installScript],
			{},
			STEP_BUDGET_MS,
			input.deadline,
			input.sleep,
		);
		if (result.exitCode === 0) return pinned;
		// Keep the actual diagnostic for operators, never the raw command output
		// in user-visible errors (npm can print authenticated registry URLs).
		console.warn("Claude Agent SDK installation failed", {
			exitCode: result.exitCode,
			version: PINNED_CLAUDE_AGENT_SDK_VERSION,
			detail: redactSecrets(
				redactSecretValues(
					`${result.stderr}\n${result.stdout}`,
					input.redact(),
				),
				2_000,
			),
		});
		throw new ClaudeCodeRunFailure(
			result.exitCode === 124
				? "its first-time SDK download timed out before it could start."
				: "its SDK setup failed before it could start.",
		);
	} catch (error) {
		if (error instanceof ResumeLater) return "pending";
		throw error;
	}
}
