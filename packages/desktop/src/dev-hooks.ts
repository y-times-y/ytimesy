/**
 * The few settings that exist only for development and the end-to-end
 * harness. Each one is decided here, from `packaged`, so an installed app can
 * never be steered by an environment variable: main.ts and local/host.ts read
 * none of the YTIMESY_DEV_* names themselves (dev-hooks.test.ts checks).
 */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { ApprovalChoice } from "../../../src/domain/computer-policy.ts";
import {
	LOCAL_PROVIDERS,
	type LocalProvider,
} from "../../../src/domain/local-route.ts";
import type { MemoryLoad } from "../../../src/domain/low-memory.ts";
import type { RecoveryDialogs } from "./local/store-chats/setup.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** Start signed in on a local web app (scripts/desktop-dev.ts). Never in an installed build. */
export function devSessionCookie(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return undefined;
	return input.env.YTIMESY_DEV_SESSION_COOKIE || undefined;
}

/** A project folder added without the native dialog (a driven run). Never in an installed build. */
export function devAddFolder(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return undefined;
	return input.env.YTIMESY_DEV_ADD_FOLDER || undefined;
}

/**
 * The folder a driven run "picks" in the choose-this-chat's-folder dialog: the
 * first line of this file, read at each pick (so a run can pick a different
 * folder each time), no dialog. A missing or empty file answers "canceled".
 * Never in an installed build.
 */
export function devPickChatFolder(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return undefined;
	const file = input.env.YTIMESY_DEV_PICK_FOLDER_FILE || undefined;
	if (!file) return undefined;
	return (): string | undefined => {
		try {
			return fs.readFileSync(file, "utf8").split("\n")[0]?.trim() || undefined;
		} catch {
			return undefined;
		}
	};
}

/**
 * A driven run's broken link to the runner: while this file exists, the
 * page's sends are not handed to the runner, so each one times out as with a
 * stuck runner (journeys/quiet-failures.e2e.ts). Never in an installed build.
 */
export function devHoldSends(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return undefined;
	const file = input.env.YTIMESY_DEV_HOLD_SENDS_FILE || undefined;
	if (!file) return undefined;
	return () => fs.existsSync(file);
}

/** That file's path, for the runner, which cannot be handed a function. */
export function devMemoryLoadFile(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return undefined;
	return input.env.YTIMESY_DEV_MEMORY_LOAD_FILE || undefined;
}

/**
 * A driven run's low memory: what the page reads of this computer's memory
 * while this file exists (its JSON), so no journey has to fill a computer
 * (journeys/low-memory-card.e2e.ts). Never in an installed build.
 */
export function devMemoryLoad(input: { packaged: boolean; env: Env }) {
	const file = devMemoryLoadFile(input);
	if (!file) return undefined;
	return (): MemoryLoad | null =>
		fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

/**
 * Chromium's mock keychain: a development run never asks macOS for the
 * Keychain (each rebuilt or reinstalled dev Electron is a new binary, and
 * "Always Allow" belongs to one binary). Keys are then not protected by the
 * OS, so never in an installed build.
 */
export function devMockKeychain(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return false;
	return input.env.YTIMESY_DEV_MOCK_KEYCHAIN === "1";
}

/**
 * Software WebGL (SwiftShader) for a driven run on a machine without a GPU,
 * such as a Linux runner under xvfb, so pages that draw with WebGL (a shader
 * background) draw as they do for a person. Never in an installed build.
 */
export function devSoftwareGl(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return false;
	return input.env.YTIMESY_DEV_SOFTWARE_GL === "1";
}

/**
 * Run with no visible window and no focus theft (proof scripts, driven runs):
 * windows are created hidden, never shown or focused, and the macOS dock icon
 * is hidden. Never in an installed build.
 */
export function devHideWindow(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return false;
	return input.env.YTIMESY_DEV_HIDE_WINDOW === "1";
}

/**
 * A hidden run whose screen nobody sees (a CI runner's virtual display): its
 * windows are shown after all, because Chromium may draw a window that is never
 * shown only once a second, and each step of a journey then waits for that.
 * Everything else of a hidden run stays (no native dialogs, no focus).
 */
export function devVirtualDisplay(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return false;
	return input.env.YTIMESY_DEV_VIRTUAL_DISPLAY === "1";
}

/**
 * A hidden run (devHideWindow) has no one to answer a native dialog, and a
 * native box is drawn on the owner's screen even when every window is hidden
 * (a driven run's recovery-key or confirm box popped up over his work). So in
 * a hidden run nothing native is ever shown: message boxes answer with their
 * cancel button (or the last one) and file dialogs answer "canceled". The
 * dev answer hooks (devAutoConfirm, devAutoRecoveryFile) do not use a dialog.
 * Never in a packaged build. Returns whether it applied.
 */
export function suppressNativeDialogs(
	dialog: Record<string, unknown>,
	input: { packaged: boolean; env: Env },
) {
	if (!devHideWindow(input)) return false;
	const pick = (args: unknown[]) => {
		const options = (args.find(
			(arg) => arg && typeof arg === "object" && "buttons" in (arg as object),
		) ?? {}) as { cancelId?: number; buttons?: unknown[] };
		const last = Math.max(0, (options.buttons?.length ?? 1) - 1);
		return options.cancelId ?? last;
	};
	dialog.showMessageBox = async (...args: unknown[]) => ({
		response: pick(args),
		checkboxChecked: false,
	});
	dialog.showMessageBoxSync = (...args: unknown[]) => pick(args);
	dialog.showErrorBox = () => undefined;
	dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
	dialog.showOpenDialogSync = () => undefined;
	dialog.showSaveDialog = async () => ({ canceled: true, filePath: "" });
	dialog.showSaveDialogSync = () => undefined;
	return true;
}

/**
 * Answer the native "push / send / pair / move to the cloud" confirmations without a dialog (a
 * driven run has no one to click it). Never in an installed build.
 */
export function devAutoConfirm(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return false;
	return input.env.YTIMESY_DEV_AUTO_CONFIRM === "1";
}

/**
 * Answer the native "move this chat to the cloud?" question from a file (a
 * driven run has no one to click it): YTIMESY_DEV_MOVE_QUESTION=<file> gets
 * each question as one JSON line, and the question stays open until
 * `<file>.answer` exists ("yes" moves; anything else is Cancel). It is used
 * up by the question it answers. Never in an installed build.
 */
export function devMoveAnswer(input: {
	packaged: boolean;
	env: Env;
}): ((question: unknown) => Promise<boolean>) | undefined {
	if (input.packaged) return undefined;
	const file = input.env.YTIMESY_DEV_MOVE_QUESTION;
	if (!file) return undefined;
	const answer = `${file}.answer`;
	return async (question) => {
		fs.appendFileSync(file, `${JSON.stringify(question)}\n`);
		while (!fs.existsSync(answer))
			await new Promise((resolve) => setTimeout(resolve, 50));
		const yes = fs.readFileSync(answer, "utf8").trim() === "yes";
		fs.rmSync(answer, { force: true });
		return yes;
	};
}

/**
 * Answer the local store's first-run recovery-key dialogs from a file (a
 * driven run has no one to click them): the key is written there and read back
 * when asked. Never in an installed build.
 */
export function devAutoRecoveryFile(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return undefined;
	return input.env.YTIMESY_DEV_AUTO_RECOVERY_FILE || undefined;
}

/** What the approval dialog is asked (the same fields confirmComputerUse shows). */
export type DevComputerQuestion = {
	readonly app: string;
	readonly tier: "normal" | "sensitive";
	readonly remote: boolean;
	readonly action: string;
};

/**
 * Answer the native "let the agent use this app?" question from a list (a
 * driven run has no one to click it): YTIMESY_DEV_COMPUTER_ANSWERS="once,deny,chat,always"
 * is read one answer per question, and "deny" once it runs out. With
 * YTIMESY_DEV_COMPUTER_LOG=<file> each question and the answer given is also
 * written there, one JSON line each, so a run can show what was asked. Never
 * in an installed build.
 */
export function devComputerAnswers(input: {
	packaged: boolean;
	env: Env;
}):
	| ((
			question?: DevComputerQuestion,
	  ) => ApprovalChoice | Promise<ApprovalChoice>)
	| undefined {
	if (input.packaged) return undefined;
	const list = input.env.YTIMESY_DEV_COMPUTER_ANSWERS;
	if (!list) return undefined;
	const queue = list
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry): entry is ApprovalChoice =>
			["once", "chat", "always", "deny"].includes(entry),
		);
	const log = input.env.YTIMESY_DEV_COMPUTER_LOG;
	// YTIMESY_DEV_COMPUTER_DELAY_MS: the answer comes this much later, as when a person takes
	// their time (the call stays in flight and the chat's banner shows meanwhile).
	const delay = Math.max(
		0,
		Number(input.env.YTIMESY_DEV_COMPUTER_DELAY_MS) || 0,
	);
	return (question) => {
		const answer = queue.shift() ?? "deny";
		if (log && question)
			fs.appendFileSync(log, `${JSON.stringify({ ...question, answer })}\n`);
		return delay
			? new Promise((resolve) => setTimeout(() => resolve(answer), delay))
			: answer;
	};
}

/** YTIMESY_DEV_COMPUTER_FAKE=1: a stand-in helper on any system (computer/dev-helper.ts). Never in an installed build. */
export function devComputerFake(input: {
	packaged: boolean;
	env: Env;
}): boolean {
	return !input.packaged && input.env.YTIMESY_DEV_COMPUTER_FAKE === "1";
}

/**
 * Write an address to a file instead of opening it (a driven run must not put
 * System Settings or a browser on the owner's screen): YTIMESY_DEV_OPEN_LOG=<file>
 * gets one address per line. While the file YTIMESY_DEV_OPEN_FAIL names exists,
 * the hand-off is refused (as the system does when no browser takes the link).
 * Never in an installed build.
 */
export function devOpenExternal(input: {
	packaged: boolean;
	env: Env;
}): ((url: string) => void) | undefined {
	if (input.packaged) return undefined;
	const log = input.env.YTIMESY_DEV_OPEN_LOG;
	if (!log) return undefined;
	const fail = input.env.YTIMESY_DEV_OPEN_FAIL;
	return (url) => {
		fs.appendFileSync(log, `${url}\n`);
		if (fail && fs.existsSync(fail))
			throw new Error("No application is set to open the link");
	};
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * A provider's model at another base URL: a proxy on this computer (the
 * end-to-end harness runs a packaged app against one). The user's API keys go
 * to this URL, so anything that is not this computer is ignored: a variable
 * in the app's environment must never be able to send keys elsewhere.
 */
export function localModelBaseUrl(env: Env) {
	const value = env.YTIMESY_LOCAL_MODEL_BASE_URL?.trim();
	if (!value) return undefined;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return undefined;
	}
	if (
		(url.protocol !== "http:" && url.protocol !== "https:") ||
		!LOOPBACK_HOSTS.has(url.hostname)
	)
		return undefined;
	return Object.fromEntries(
		LOCAL_PROVIDERS.map((provider) => [provider, url.toString()]),
	) as Partial<Record<LocalProvider, string>>;
}

/** Where ChatGPT's Codex backend is (a ChatGPT plan login's model requests and catalog). */
const CODEX_BACKEND = "https://chatgpt.com/backend-api";
/** Where a Grok plan's (or an xAI key's) model requests go. */
const XAI_API = "https://api.x.ai/v1";
/** Where a Grok sign-in is made and renewed. */
const XAI_SIGN_IN = "https://auth.x.ai/oauth2";

/**
 * A plan's backend at another base URL on this computer (the end-to-end
 * harness's scripted one). The plan's login goes to it, so anything that is
 * not this computer is ignored, and an installed build never reads it.
 */
function devBackend(packaged: boolean, set: string | undefined) {
	const value = set?.trim();
	if (packaged || !value) return undefined;
	try {
		const url = new URL(value);
		if (
			(url.protocol !== "http:" && url.protocol !== "https:") ||
			!LOOPBACK_HOSTS.has(url.hostname)
		)
			return undefined;
		return url.toString().replace(/\/$/, "");
	} catch {
		return undefined;
	}
}

/** The ChatGPT plan's Codex backend in a development run. */
export const devCodexBackend = (input: { packaged: boolean; env: Env }) =>
	devBackend(input.packaged, input.env.YTIMESY_DEV_CODEX_BACKEND);

/** The Grok plan's API in a development run. */
export const devXaiBackend = (input: { packaged: boolean; env: Env }) =>
	devBackend(input.packaged, input.env.YTIMESY_DEV_XAI_BACKEND);

/** A fetch that sends what is for `from` to `base` instead; everything else as is. */
const redirected =
	(from: string) =>
	(base: string, inner: typeof fetch = fetch): typeof fetch =>
	(target, init) => {
		const url = String(target instanceof Request ? target.url : target);
		return url.startsWith(from)
			? inner(`${base}${url.slice(from.length)}`, init)
			: inner(target, init);
	};

/** What is for ChatGPT's Codex backend goes to `base`. */
export const codexBackendFetch = redirected(CODEX_BACKEND);
/** What is for xAI's API goes to `base`, and its sign-in to `base`/oauth2. */
export const xaiBackendFetch = (base: string, inner: typeof fetch = fetch) =>
	redirected(XAI_API)(base, redirected(XAI_SIGN_IN)(`${base}/oauth2`, inner));

/**
 * A driven run's days: the Grok sign-in's clock is ahead by the number of days
 * in this file, and its age is looked at often, so a journey need not wait for
 * them (journeys/grok-sign-in.e2e.ts). Never in an installed build.
 */
export function devGrokClock(input: { packaged: boolean; env: Env }) {
	const file = input.packaged
		? undefined
		: input.env.YTIMESY_DEV_GROK_DAYS_FILE || undefined;
	if (!file) return undefined;
	return {
		lookEveryMs: 500,
		now: () =>
			Date.now() +
			(fs.existsSync(file) ? Number(fs.readFileSync(file, "utf8")) || 0 : 0) *
				86_400_000,
	};
}

/**
 * A development run (mock keychain: keys are not OS-protected anyway) saves the
 * local store's recovery key itself, to a 0600 file in the store's directory,
 * instead of asking at every launch the person did not confirm. The store's
 * key is confirmed saved at once and the dialog never comes back. A locked
 * store opens from that file when it has the key, else the real dialog asks.
 * Never in an installed build: `fallback` is returned as is.
 */
export function devRecoveryDialogs(
	input: { packaged: boolean; env: Env; directory: string },
	fallback: RecoveryDialogs,
): RecoveryDialogs {
	if (!devMockKeychain(input)) return fallback;
	const file = path.join(input.directory, "dev-recovery-key.txt");
	return {
		showNewKey: async (key) => {
			fs.mkdirSync(input.directory, { recursive: true, mode: 0o700 });
			fs.writeFileSync(file, `${key}\n`, { mode: 0o600 });
			fs.chmodSync(file, 0o600);
			return true;
		},
		askRecoveryKey: async (problem) => {
			if (!problem) {
				try {
					return fs.readFileSync(file, "utf8");
				} catch {
					// No saved key here: ask the person.
				}
			}
			return fallback.askRecoveryKey(problem);
		},
		...(fallback.showKeyLost ? { showKeyLost: fallback.showKeyLost } : {}),
	};
}

/**
 * How soon the app first looks whether Claude Code should update itself. An
 * unpackaged run never does it unless asked: it runs beside the developer's
 * own Claude Code, which is not its to change.
 */
export function claudeAutoUpdateFirstCheck(
	input: { packaged: boolean; env: Env },
	usual: number,
): number | null {
	if (input.packaged) return usual;
	const value = Number(input.env.YTIMESY_DEV_CLAUDE_AUTO_UPDATE_MS);
	return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Where the CLI manager reads the newest CLI versions (npm's public registry
 * by default): a registry on this computer for a driven run. Only loopback,
 * and never in an installed build; nothing else can redirect that request.
 */
export function devCliRegistry(input: { packaged: boolean; env: Env }) {
	return devLoopback(input.packaged, input.env.YTIMESY_DEV_CLI_REGISTRY);
}

/** Where a driven run's list of what each Claude model needs is served instead of the app's own site. */
export function devClaudeNeedsOrigin(input: { packaged: boolean; env: Env }) {
	return devLoopback(input.packaged, input.env.YTIMESY_DEV_CLAUDE_NEEDS_ORIGIN);
}

function devLoopback(packaged: boolean, set: string | undefined) {
	if (packaged) return undefined;
	const value = set?.trim();
	if (!value) return undefined;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return undefined;
	}
	if (
		(url.protocol !== "http:" && url.protocol !== "https:") ||
		!LOOPBACK_HOSTS.has(url.hostname)
	)
		return undefined;
	return url.toString().replace(/\/+$/, "");
}

/**
 * An update without a feed (a driven run of the update prompt): the first check
 * "downloads" the version named by YTIMESY_DEV_UPDATE_READY, and installing
 * only appends how it was asked to YTIMESY_DEV_UPDATE_LOG, never replacing the
 * app. YTIMESY_DEV_UPDATE_CURRENT_VERSION stands in for the app's version (to
 * try the below-the-minimum case); YTIMESY_DEV_UPDATE_BUSY_FILE stands in for
 * a running local chat while that file exists. For the check schedule:
 * YTIMESY_DEV_UPDATE_AVAILABLE_FILE makes the version "published" only while
 * that file exists (before it, a check finds nothing newer),
 * YTIMESY_DEV_UPDATE_FAIL_CHECKS=<n> fails that many first checks,
 * YTIMESY_DEV_UPDATE_POLL_MS / _RESUME_DELAY_MS / _RETRY_MS shorten the waits,
 * and YTIMESY_DEV_UPDATE_WAKE_FILE, once written, is a wake from sleep (the
 * file is removed again). Every check is appended to YTIMESY_DEV_UPDATE_LOG.
 * Never in an installed build.
 */
export function devFakeUpdate(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return undefined;
	const version = input.env.YTIMESY_DEV_UPDATE_READY?.trim();
	if (!version) return undefined;
	const log = input.env.YTIMESY_DEV_UPDATE_LOG || undefined;
	const busyFile = input.env.YTIMESY_DEV_UPDATE_BUSY_FILE || undefined;
	const emitter = new EventEmitter();
	/** YTIMESY_DEV_UPDATE_UNSIGNED=1: this build cannot install updates (unsigned macOS). */
	const installable = input.env.YTIMESY_DEV_UPDATE_UNSIGNED !== "1";
	const record = (entry: Record<string, unknown>) => {
		if (!log) return;
		try {
			fs.appendFileSync(log, `${JSON.stringify(entry)}\n`);
		} catch {
			// A log that cannot be written is not worth failing the run for.
		}
	};
	const availableFile =
		input.env.YTIMESY_DEV_UPDATE_AVAILABLE_FILE || undefined;
	/** The native updater (macOS) has the update once this file exists. */
	const stagedFile = input.env.YTIMESY_DEV_UPDATE_STAGED_FILE || undefined;
	const wakeFile = input.env.YTIMESY_DEV_UPDATE_WAKE_FILE || undefined;
	let failChecks = Number(input.env.YTIMESY_DEV_UPDATE_FAIL_CHECKS) || 0;
	const ms = (name: string) => {
		const value = Number(input.env[name]);
		return Number.isFinite(value) && value > 0 ? value : undefined;
	};
	const updater = Object.assign(emitter, {
		autoDownload: false,
		autoInstallOnAppQuit: false,
		allowDowngrade: false,
		allowPrerelease: false,
		isUpdateSupported: (_info: { version: string }) => true,
		setFeedURL: (_options: unknown) => {},
		checkForUpdates: async () => {
			record({ call: "check", at: Date.now() });
			emitter.emit("checking-for-update");
			if (failChecks > 0) {
				failChecks -= 1;
				emitter.emit("error", new Error("the feed is not answering"));
				return null;
			}
			if (availableFile && !fs.existsSync(availableFile)) {
				emitter.emit("update-not-available", { version: "0.0.0" });
				return null;
			}
			emitter.emit("update-available", { version });
			// An unsigned build only learns the version exists: nothing downloads.
			if (installable) emitter.emit("update-downloaded", { version });
			return null;
		},
		quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) =>
			record({ call: "quitAndInstall", isSilent, isForceRunAfter }),
	});
	return {
		updater,
		...(stagedFile
			? {
					onStaged: (staged: () => void) => {
						const timer = setInterval(() => {
							if (!fs.existsSync(stagedFile)) return;
							clearInterval(timer);
							staged();
						}, 100);
						timer.unref();
					},
				}
			: {}),
		version,
		installable,
		currentVersion: input.env.YTIMESY_DEV_UPDATE_CURRENT_VERSION || undefined,
		firstCheckDelayMs: 1_000,
		/** Shorter waits of the check schedule (undefined: the product's own). */
		checkEveryMs: ms("YTIMESY_DEV_UPDATE_POLL_MS"),
		resumeCheckDelayMs: ms("YTIMESY_DEV_UPDATE_RESUME_DELAY_MS"),
		failedCheckRetryMs: ms("YTIMESY_DEV_UPDATE_RETRY_MS"),
		/** Calls `wake` each time the wake file is written (then removes it). */
		watchWake(wake: () => void) {
			if (!wakeFile) return;
			const timer = setInterval(() => {
				if (!fs.existsSync(wakeFile)) return;
				try {
					fs.rmSync(wakeFile);
				} catch {
					return;
				}
				record({ call: "wake", at: Date.now() });
				wake();
			}, 200);
			timer.unref();
		},
		/** A local chat "runs" while YTIMESY_DEV_UPDATE_BUSY_FILE exists. */
		busy: () => (busyFile ? fs.existsSync(busyFile) : false),
		/** Calls `changed` whenever that file appears or goes away. */
		watchBusy(changed: () => void) {
			if (!busyFile) return;
			let last = fs.existsSync(busyFile);
			const timer = setInterval(() => {
				const now = fs.existsSync(busyFile);
				if (now === last) return;
				last = now;
				changed();
			}, 200);
			timer.unref();
		},
	};
}

/** A file that, once written, ends the local runner as a crash does (e2e journeys). Never in an installed build. */
export function devCrashRunnerFile(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return undefined;
	return input.env.YTIMESY_DEV_CRASH_RUNNER_FILE || undefined;
}

/** Shortens the bound after which a silent local turn is ended (e2e journeys). Never in an installed build. */
export function devTurnSilentMs(input: { packaged: boolean; env: Env }) {
	if (input.packaged) return undefined;
	const ms = Number(input.env.YTIMESY_DEV_TURN_SILENT_MS);
	return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/** How long a dead runner waits before it starts again, so a driven run can see the connection state (e2e journeys). Never in an installed build. */
export function devRunnerRestartDelayMs(input: {
	packaged: boolean;
	env: Env;
}) {
	if (input.packaged) return 0;
	const ms = Number(input.env.YTIMESY_DEV_RUNNER_RESTART_DELAY_MS);
	return Number.isFinite(ms) && ms > 0 ? ms : 0;
}
