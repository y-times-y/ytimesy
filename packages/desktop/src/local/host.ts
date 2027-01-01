/**
 * Local chats in the main process (docs/local-execution.md): the store
 * (keychain-encrypted identity and keys, picked folders), the runner worker
 * (restarted whenever they change), and the bridge's `local` calls. Every
 * call must come from an app page; the page never gets a key or the identity
 * back, only LocalChatsState.
 */

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import {
	app,
	BrowserWindow,
	dialog,
	type IpcMainInvokeEvent,
	ipcMain,
	powerMonitor,
	safeStorage,
	session,
	shell,
} from "electron";
import type { DesktopEventName } from "../../../../src/domain/analytics.ts";
import type {
	DevicePairing,
	LocalChatsState,
} from "../../../../src/domain/desktop-bridge.ts";
import { errorClassOf } from "../../../../src/domain/diagnostics-event.ts";
import type { FolderCheck } from "../../../../src/domain/folder-access.ts";
import type {
	HtmlPreviewCapture,
	HtmlPreviewPort,
} from "../../../../src/domain/html-render.ts";
import { capabilitiesFromState } from "../../../../src/domain/local-capabilities.ts";
import {
	isLocalCliProvider,
	isLocalProvider,
	isLocalSignInProvider,
} from "../../../../src/domain/local-route.ts";
import type { ReplyRenderer } from "../../../../src/domain/mod-reply-blocks.ts";
import type { ComputerLogins } from "../../../../src/domain/y-squared-local.ts";
import { sessionWatchTargets } from "../../../../src/local-sessions/roots.ts";
import {
	claudeCodeBinary,
	claudeCodeInstalled,
	claudeCodeSignedIn,
} from "../../../../src/server/jobs/device-claude-code.ts";
import {
	codexPlanModels,
	pollCodexSignIn,
	startCodexSignIn,
} from "../../../../src/server/jobs/device-codex.ts";
import {
	adoptCloudBranch,
	chatWorktreeDirectory,
	folderRepository,
	pushApprovedLocally,
	pushChatBranch,
	git as runGit,
} from "../../../../src/server/jobs/device-workspace.ts";
import {
	parseXaiLogin,
	XaiLoginExpired,
	xaiLoginJson,
} from "../../../../src/server/jobs/device-xai.ts";
import { folderAccessNotice } from "../../../../src/server/jobs/folder-access.ts";
import type { ClaudePids } from "../../../../src/server/jobs/local-claude-background.ts";
import { setFolderCheckSink } from "../../../../src/server/jobs/local-failure-sink.ts";
import {
	answerLocalPush,
	localPushStatus,
} from "../../../../src/server/jobs/local-push-requests.ts";
import { localShell } from "../../../../src/server/jobs/local-workspace-machines.ts";
import {
	type BrowserToMain,
	type BrowserToWorker,
	isBrowserToMain,
} from "../browser/link.ts";
import { CHANNELS } from "../channels.ts";
import {
	type ComputerToMain,
	type ComputerToWorker,
	isComputerToMain,
} from "../computer/link.ts";
import {
	confirmChatFolder,
	confirmCliUpdate,
	confirmMove,
	confirmPair,
	confirmPush,
} from "../confirm.ts";
import {
	claudeAutoUpdateFirstCheck,
	codexBackendFetch,
	devAddFolder,
	devAutoConfirm,
	devAutoRecoveryFile,
	devClaudeNeedsOrigin,
	devCliRegistry,
	devCodexBackend,
	devCrashRunnerFile,
	devGrokClock,
	devHoldSends,
	devMemoryLoad,
	devMemoryLoadFile,
	devMockKeychain,
	devMoveAnswer,
	devPickChatFolder,
	devRecoveryDialogs,
	devRunnerRestartDelayMs,
	devTurnSilentMs,
	devXaiBackend,
	localModelBaseUrl,
	xaiBackendFetch,
} from "../dev-hooks.ts";
import { modsDirectory } from "../mods/mods-repo.ts";
import {
	createSessionImporter,
	importedChatId,
} from "./agent-session-import.ts";
import {
	createAgentSessionService,
	parseAgentSessionsRequest,
} from "./agent-sessions.ts";
import { createReaderPool } from "./agent-sessions-pool.ts";
import {
	AGENT_READ_BUDGET_MS,
	createSpareReader,
	discoverInWorker,
	readInWorker,
	startUtilityReader,
} from "./agent-sessions-run.ts";
import { allowChatFolder } from "./allow-chat-folder.ts";
import { autoSources, readAutoRecord, writeAutoRecord } from "./auto-logins.ts";
import { registerChatFilesIpc } from "./chat-files-ipc.ts";
import { checkChatFolder } from "./chat-folder.ts";
import { createChatsCall } from "./chats-bridge.ts";
import { chatFolderStatus, chooseChatFolder } from "./choose-chat-folder.ts";
import {
	type AutoUpdate,
	CHECK_EVERY_MS,
	claudeOpenHere,
	createAutoUpdate,
	FIRST_CHECK_MS,
	updatesTurnedOff,
	WAITING_CHECK_MS,
} from "./cli-tools/auto-update.ts";
import { createClaudeNeeds } from "./cli-tools/claude-needs.ts";
import { registerCliToolsIpc } from "./cli-tools/ipc.ts";
import { createLatest } from "./cli-tools/latest.ts";
import { createCliTools } from "./cli-tools/manager.ts";
import { createCodexModels } from "./codex-models.ts";
import { ensureChatFolder, planChatFolder } from "./ensure-chat-folder.ts";
import { createGrokModels } from "./grok-models.ts";
import { createGrokSignIn } from "./grok-sign-in.ts";
import { isHeavyRead } from "./heavy-read.ts";
import { createLeftoverGuard } from "./leftover-guard.ts";
import {
	adoptCodexCliLogin,
	adoptGrokCliLogin,
	adoptXaiEnvKey,
	type DetectedLogins,
	detectedProviders,
	detectLogins,
} from "./logins.ts";
import { localMemoryDirectory, registerMemoryIpc } from "./memory-ipc.ts";
import { readMemoryLoad } from "./memory-load.ts";
import { ReadApprovalCenter, readQuestion } from "./read-approvals.ts";
import { gitVersion } from "./requirements.ts";
import { chatWorktreeToReveal } from "./reveal.ts";
import type {
	CustomizeOp,
	PluginToolOffer,
	RunnerWorkerCommand,
	RunnerWorkerData,
	RunnerWorkerMessage,
} from "./runner-worker.ts";
import { SealingKeys } from "./sealing-key.ts";
import {
	type CopyInfo,
	markNewer,
	planAdopt,
	type SessionCopies,
} from "./session-copies-core.ts";
import { createSessionSync } from "./session-sync.ts";
import { snapshotTargets } from "./session-sync-files.ts";
import { recoveryDialogs } from "./store-chats/dialogs.ts";
import { nativeDialogSurface } from "./store-chats/native.ts";
import { describeStoreCheck, storeCheck } from "./store-chats/parity.ts";
import {
	askServerFlags,
	decideLocalOnly,
	decideRollout,
	storeOnDisk,
} from "./store-chats/rollout.ts";
import {
	accountIdFromIdentity,
	localFirstEnabled,
	openStoreKey,
	type RecoveryDialogs,
	samePairing,
	storeDirectory,
} from "./store-chats/setup.ts";
import { ChatStore } from "./store-chats/store.ts";
import {
	recordStoreNotice,
	showStoreNotice,
} from "./store-chats/store-notice.ts";

/**
 * How long a replaced runner may keep finishing its turns (it exits by itself
 * once they end); a turn still running then is taken back by the edge when
 * its lease lapses, and runs again.
 */
const REPLACED_RUNNER_GRACE_MS = 30 * 60_000;
/** How often the server is asked again whether this user is on the local-first rollout. */
const ROLLOUT_REFRESH_MS = 10 * 60_000;

import {
	type KeychainKind,
	keychainKind,
	WEAK_KEYCHAIN_MESSAGE,
} from "./keychain.ts";
import { type Cipher, LocalChatsStore } from "./store.ts";

/**
 * Whether keys are really encrypted at rest: macOS Keychain, Windows DPAPI,
 * or a Linux keyring (libsecret, KWallet). Linux without one falls back to
 * Chromium's "basic_text" (a fixed key), no better than plain text.
 */
let asyncKeychain: boolean | undefined;

/**
 * Looks the OS keychain up once (Electron's async safeStorage: the sync forms
 * are deprecated). Called before `systemKeychain` is read.
 */
export async function prepareKeychain() {
	if (asyncKeychain === undefined)
		asyncKeychain = await safeStorage.isAsyncEncryptionAvailable();
	return asyncKeychain;
}

export function keychainState(): KeychainKind {
	return keychainKind({
		platform: process.platform,
		available: Boolean(asyncKeychain),
		devMock: devMockKeychain({ packaged: app.isPackaged, env: process.env }),
		...(process.platform === "linux"
			? { backend: safeStorage.getSelectedStorageBackend() }
			: {}),
	});
}

export function systemKeychain() {
	return keychainState() === "system";
}

/** The OS keychain (Keychain, DPAPI, libsecret); plain base64 only where none exists. */
function keychainCipher(): Cipher {
	return {
		encrypt: async (plain) =>
			(await prepareKeychain())
				? `k:${(await safeStorage.encryptStringAsync(plain)).toString("base64")}`
				: `p:${Buffer.from(plain, "utf8").toString("base64")}`,
		decrypt: async (sealed) =>
			sealed.startsWith("k:")
				? (
						await safeStorage.decryptStringAsync(
							Buffer.from(sealed.slice(2), "base64"),
						)
					).result
				: Buffer.from(sealed.slice(2), "base64").toString("utf8"),
	};
}

export async function startLocalChats(input: {
	readonly userData: string;
	readonly appOrigin: string;
	readonly appVersion: string;
	readonly fromApp: (event: IpcMainInvokeEvent) => void;
	readonly isAppUrl: (url: string) => boolean;
	readonly report: (name: DesktopEventName, errorClass?: string) => void;
	/** A failed local turn or a runner that stopped (error class only is kept). */
	/** A local turn or the runner failed: the error object, or only its class name (from the runner's worker). */
	readonly reportFailure?: (error?: unknown, errorClass?: string) => void;
	/** A project folder did not open at the first look (codes only) for the diagnostics log. */
	readonly reportFolderCheck?: (check: FolderCheck) => void;
	/** A damaged local store was set aside at open (class only, no content) for the diagnostics log. */
	readonly reportStoreReset?: (restored: boolean) => void;
	/** Runs a full-access plugin's tool for a chat (plugins/plugins-service.ts); absent: plugins off. */
	readonly pluginCall?: (
		name: string,
		input: unknown,
		cwd: string | null,
	) => Promise<string>;
	/** The Customize chat's self-check and look tool (mods/self-check-guard.ts); absent: no mods. */
	readonly customize?: (call: {
		readonly op: CustomizeOp;
		readonly turnId: string;
		readonly tool?: string;
		readonly screens?: readonly string[];
		readonly inspect?: unknown;
	}) => Promise<unknown>;
	/** Draws a chat's inline page in a hidden window of its own (html-preview/); absent: previews check structure only. */
	readonly htmlPreview?: HtmlPreviewPort;
	/** Every local turn's progress (its first one says the turn started: plugins' hooks). */
	readonly onTurnProgress?: (event: {
		readonly sessionId: string;
		readonly turnId: string;
		readonly settled?: string;
	}) => void;
	/** A local turn ended (completed, failed or stopped): the mods folder takes its checkpoint. */
	readonly onTurnSettled?: (event: {
		readonly sessionId: string;
		readonly turnId?: string;
		readonly items: readonly unknown[];
	}) => void;
	/**
	 * Whether a pairing's edge may run this computer's chats: ytimesy's own
	 * hosts (or this computer, in tests). A page cannot point the runner at
	 * another server, which would then run commands in the user's folders.
	 */
	readonly allowEdge: (origin: string) => boolean;
	/** The state changed (the tray and the quit check read it again). */
	readonly onChange?: () => void;
	/** The built-in browser: runs the runner's browser calls (browser/link.ts). */
	readonly browser?: (
		message: BrowserToMain,
		reply: (message: BrowserToWorker) => void,
	) => void;
	/** Opt-in computer use: runs the runner's computer calls (computer/link.ts). */
	readonly computer?: (
		message: ComputerToMain,
		reply: (message: ComputerToWorker) => void,
	) => void;
	/** The person's computer use switch now: the runner offers no computer tools while it is off. */
	readonly computerEnabled?: () => boolean;
	/** Computer use is part of this build (a Mac with the helper): only then is a turn told about it while it is off. */
	readonly computerAvailable?: () => boolean;
	readonly env?: NodeJS.ProcessEnv;
}) {
	// The checks this process makes itself (a folder just picked); the runner posts its own.
	setFolderCheckSink(input.reportFolderCheck ?? null);
	const env = input.env ?? process.env;
	const onChange = input.onChange;
	await prepareKeychain();
	const store = await LocalChatsStore.open(input.userData, keychainCipher());
	// Other devices using this computer's chats (docs/design/local-first-chats.md
	// 3.5): on by default, asked about first only when the person chose that, a
	// log is kept here. Sealing keys for the transit queue (3.6) live beside the store.
	const readCenter = new ReadApprovalCenter({
		directory: path.join(input.userData, "chats"),
		ask: devAutoConfirm({ packaged: app.isPackaged, env })
			? async () => true
			: readQuestion((options) => dialog.showMessageBox(options)),
		...(env.YTIMESY_REMOTE_READS === "0" ? { initialRemoteReads: false } : {}),
	});
	const sealing = await SealingKeys.open({
		directory: path.join(input.userData, "chats"),
		cipher: keychainCipher(),
	}).catch(() => null);
	/** One id per launch of the app: a turn left running by another launch is an orphan (store-chats). */
	let launchEpoch = crypto.randomUUID();
	/** When the runner last died by itself: it is started again, unless it keeps dying. */
	let runnerCrashes: number[] = [];
	/** Set once the runner crashed too often to restart: a send then does not wait for it. */
	let runnerGaveUp = false;
	/**
	 * The local chat store (phase 1, flag YTIMESY_LOCAL_FIRST): its data key,
	 * once the account's key is open and the recovery key saved. The runner
	 * starts without it meanwhile (chats never wait on a dialog) and restarts
	 * with it when it is ready.
	 */
	let storeKey: { account: string; key: Buffer } | null = null;
	const storeKeyTried = new Set<string>();
	const storeDialogs = (directory: string): RecoveryDialogs => {
		const auto = devAutoRecoveryFile({ packaged: app.isPackaged, env });
		if (auto)
			return {
				showNewKey: async (key) => {
					fs.writeFileSync(auto, key);
					return true;
				},
				askRecoveryKey: async () => fs.readFileSync(auto, "utf8"),
			};
		return devRecoveryDialogs(
			{ packaged: app.isPackaged, env, directory },
			recoveryDialogs(nativeDialogSurface()),
		);
	};
	const keychainWrap = {
		// The chat store's data key is never put under a fixed key (Linux with no
		// keyring): the refusal leaves the recovery key as the only way in, which
		// the person is told when it is made.
		wrap: async (data: Buffer) => {
			if (!(await prepareKeychain()) || !systemKeychain())
				throw new Error(WEAK_KEYCHAIN_MESSAGE);
			return safeStorage.encryptStringAsync(data.toString("base64"));
		},
		unwrap: async (sealed: Buffer) =>
			Buffer.from(
				(await safeStorage.decryptStringAsync(sealed)).result,
				"base64",
			),
	};
	/**
	 * What the server last said about this account's rollout (the app asks it
	 * with its device identity; the page is never asked). Null: not known yet.
	 */
	let serverRollout: { account: string; value: boolean } | null = null;
	/** What the server last said about local-only chats for this account (an older server never says on). */
	let serverLocalOnly: { account: string; value: boolean } | null = null;
	/**
	 * Local-only chats (docs/design/local-only-chats.md): sends from this app's
	 * window for a chat the server holds nothing of run on this computer alone.
	 * Off by default; needs the open store.
	 */
	const localOnlyFor = (account: string | null) =>
		decideLocalOnly({
			env: env.YTIMESY_LOCAL_ONLY,
			account,
			server:
				serverLocalOnly?.account === account ? serverLocalOnly.value : null,
			active: Boolean(account && storeKey?.account === account),
		});
	/** The mode is configured for this account (a development list, or the server said on), whether or not the store is open yet. */
	const localOnlyWanted = (account: string | null) =>
		decideLocalOnly({
			env: env.YTIMESY_LOCAL_ONLY,
			account,
			server:
				serverLocalOnly?.account === account ? serverLocalOnly.value : null,
			active: true,
		});
	const rolloutFor = (account: string | null) =>
		decideRollout({
			env: env.YTIMESY_LOCAL_FIRST,
			account,
			server: serverRollout?.account === account ? serverRollout.value : null,
			onDisk: account
				? storeOnDisk(storeDirectory(input.userData, account))
				: false,
			storeOpen: Boolean(account && storeKey?.account === account),
		});
	/** What the page may use right now: reads of the store, and starting new chats here. */
	const chatsGate = () => {
		const device = store.device();
		const account = device ? accountIdFromIdentity(device.identity) : null;
		const { active, newChats } = rolloutFor(account);
		// Local-only mode is told to the page only when it is on (an older page ignores it).
		return localOnlyFor(account)
			? { active, newChats, localOnly: true as const }
			: { active, newChats };
	};
	let pushedGate = "";
	const pushChatsState = () => {
		const gate = chatsGate();
		const text = JSON.stringify(gate);
		if (text === pushedGate) return;
		pushedGate = text;
		for (const window of BrowserWindow.getAllWindows()) {
			const contents = window.webContents;
			if (!contents.isDestroyed() && input.isAppUrl(contents.getURL()))
				contents.send(CHANNELS.chatsState, gate);
		}
		// A bulk import cut off by a quit continues once the store is open again.
		if (gate.active) onStoreActive?.();
	};
	let onStoreActive: (() => void) | undefined;
	/** Asks the server about the signed-in account's rollout and acts on a change. */
	const refreshServerRollout = async () => {
		const device = store.device();
		const account = device ? accountIdFromIdentity(device.identity) : null;
		// Development flags that name this account decide without the server.
		if (
			!device ||
			!account ||
			(localFirstEnabled(env.YTIMESY_LOCAL_FIRST, account) &&
				localFirstEnabled(env.YTIMESY_LOCAL_ONLY, account))
		)
			return;
		const answer = await askServerFlags({
			edgeUrl: device.edgeUrl,
			identity: device.identity,
		});
		if (answer === null || store.device()?.deviceId !== device.deviceId) return;
		const wasLocalOnly = localOnlyFor(account);
		serverRollout = { account, value: answer.localFirst };
		serverLocalOnly = { account, value: answer.localOnly };
		// The runner holds the mode it started with: a change starts it again.
		if (worker && localOnlyFor(account) !== wasLocalOnly) startRunner();
		// The key and recovery flow starts here; the runner restarts with the store once it is open.
		if (rolloutFor(account).openStore && storeKey?.account !== account)
			localStoreFor(device);
		pushChatsState();
	};
	let rolloutAskedFor: string | null = null;
	const localStoreFor = (
		device: ReturnType<typeof store.device>,
	): RunnerWorkerData["localStore"] => {
		if (!device) return undefined;
		const account = accountIdFromIdentity(device.identity);
		if (!account || !rolloutFor(account).openStore) return undefined;
		const directory = storeDirectory(input.userData, account);
		if (storeKey?.account === account)
			return {
				directory,
				keyHex: storeKey.key.toString("hex"),
				epoch: launchEpoch,
				verify: env.YTIMESY_LOCAL_FIRST_VERIFY === "1",
				...(localOnlyFor(account) ? { localOnly: true as const } : {}),
			};
		if (!storeKeyTried.has(account)) {
			storeKeyTried.add(account);
			void openStoreKey({
				directory,
				keychain: keychainWrap,
				dialogs: storeDialogs(directory),
			})
				.then((key) => {
					if (!key) return;
					// A notice left by a quit before it was shown.
					void showStoreNotice(directory, (options) =>
						dialog.showMessageBox(options),
					).catch(() => undefined);
					storeKey = { account, key };
					if (worker) startRunner();
					pushChatsState();
				})
				.catch(() => undefined);
		}
		return undefined;
	};
	/** Help > Diagnostics > Local store check: the store's health and parity results, counts only. */
	const checkLocalStore = async () => {
		const device = store.device();
		const account = device ? accountIdFromIdentity(device.identity) : null;
		if (!account || !rolloutFor(account).openStore)
			return "The local store is off.";
		if (!storeKey || storeKey.account !== account)
			return "The local store is not open yet.";
		const directory = storeDirectory(input.userData, account);
		const opened = storeKey;
		let checked: ChatStore | null = null;
		try {
			checked = ChatStore.open(directory, opened.key, { passive: true });
			const report = storeCheck(checked);
			const text = describeStoreCheck(report);
			fs.writeFileSync(
				path.join(directory, "store-check.json"),
				JSON.stringify({ at: new Date().toISOString(), ...report }),
				{ mode: 0o600 },
			);
			return text;
		} catch {
			return "The local store could not be opened for the check.";
		} finally {
			checked?.close();
		}
	};
	let worker: Worker | null = null;
	/** The allowed plugins' tools, sent to every runner (a new one gets them at start). */
	let pluginTools: readonly PluginToolOffer[] = [];
	let replyRenderers: readonly ReplyRenderer[] = [];
	/** Why this computer unpaired itself, shown until it is paired again. */
	let unpairedNote: string | undefined;
	let runner: {
		status: LocalChatsState["runner"];
		running: number;
		message?: string;
		restarting?: boolean;
	} = { status: "off", running: 0 };

	/** A ChatGPT sign-in in progress, or why the last one failed. */
	let codexSignIn: LocalChatsState["codexSignIn"];
	/** The Claude Code CLI on this computer (its version), once looked for. */
	let claudeCode: string | null = null;
	/** Whether it is signed in (null: not asked yet or cannot be told). */
	let claudeSignedIn: boolean | null = null;
	/** The Codex and Grok CLIs and an xAI key found here (presence only). */
	let logins: DetectedLogins | undefined;
	/** Git (its version) and, on Windows, Git Bash, once looked for. */
	let git: string | null | undefined;
	let gitBash = true;
	const state = (): LocalChatsState => {
		const saved = store.state(runner);
		return {
			...saved,
			...(!saved.paired && unpairedNote ? { message: unpairedNote } : {}),
			// Claude Code is offered when its CLI is here: it signs in by itself.
			// Signed out, its models are not offered; unknown keeps them.
			providers:
				claudeCode && claudeSignedIn !== false
					? [...saved.providers, "claude-code"]
					: saved.providers,
			claudeCode,
			claudeCodeAuth: !claudeCode
				? "unknown"
				: claudeSignedIn === null
					? "unknown"
					: claudeSignedIn
						? "signed-in"
						: "signed-out",
			...(logins
				? {
						logins,
						detected: detectedProviders(logins, saved.providers),
					}
				: {}),
			keychain: systemKeychain() ? "system" : "none",
			...(git !== undefined ? { git } : {}),
			gitBash,
			chatAccess: {
				allowed: readCenter.remoteReads(),
				askFirst: readCenter.askFirst(),
			},
			...(codexSignIn ? { codexSignIn } : {}),
			grokSignIn: grok.state(),
			...(parseXaiLogin(store.keys().xai ?? "") ? { grokPlan: true } : {}),
		};
	};
	/** xAI's API, or the development one (devXaiBackend). */
	const xaiBase = devXaiBackend({ packaged: app.isPackaged, env });
	const xaiFetch = xaiBase ? xaiBackendFetch(xaiBase) : fetch;
	/** The Grok login's own model list (a model open to some accounts only), once a day. */
	const grokModels = createGrokModels({
		key: () => store.keys().xai,
		readAt: () => store.planModelsReadAt("xai"),
		save: (models) => {
			store.setPlanModels("xai", models);
			if (worker) updateRunner();
			else broadcast();
		},
		fetch: xaiFetch,
	});
	/** The pages and the runner hear of another login, or of one gone. */
	const loginsChanged = () => {
		if (worker) updateRunner();
		else broadcast();
	};
	const grokClock = devGrokClock({ packaged: app.isPackaged, env });
	/** Grok's own sign-in here, and the one place that renews it (grok-sign-in.ts). */
	const grok = createGrokSignIn({
		key: () => store.keys().xai,
		save: (login) => store.setKey("xai", login),
		signedOut: () => store.grokSignedOut(),
		endSignIn: () => store.endGrokSignIn(),
		changed: loginsChanged,
		renewed: () => {
			loginsChanged();
			// Its model list can be read again, when due.
			void grokModels.refresh();
		},
		signedIn: () => newGrokLogin(),
		fetch: xaiFetch,
		...(grokClock ? { now: grokClock.now } : {}),
	});
	/** Another Grok login or key: the last one's models are not its own. */
	const newGrokLogin = () => {
		store.forgetPlanModels("xai");
		void grokModels.refresh({ now: true });
	};
	/** Takes a login found on this computer into use: read now, kept in the keychain, never sent. */
	const useLogin = async (source: unknown) => {
		if (source === "codex-cli") {
			await store.setKey(
				"codex",
				JSON.stringify(
					adoptCodexCliLogin(env.HOME ?? env.USERPROFILE ?? os.homedir()),
				),
			);
			updateRunner();
			await refreshCodexModels();
		} else if (source === "grok-cli") {
			await store.setKey(
				"xai",
				await adoptGrokCliLogin(env.HOME ?? env.USERPROFILE ?? os.homedir()),
			);
			grok.cancel();
			updateRunner();
			newGrokLogin();
		} else if (source === "xai-env") {
			await store.setKey("xai", adoptXaiEnvKey(env));
			grok.cancel();
			updateRunner();
			newGrokLogin();
		} else throw new Error("Unknown login.");
	};
	/** A Codex or Grok login already signed in here is taken into use at once, once (auto-logins.ts). */
	const useFoundLogins = async () => {
		if (!logins) return;
		const record = readAutoRecord(input.userData);
		const sources = autoSources(logins, store.state(runner).providers, record);
		if (!sources.length) return;
		// A source is remembered only once it is in use (so signing out keeps it
		// out); one that could not be read (an expired sign-in) is tried again at
		// the next check, and the person fixes it in the CLI.
		for (const source of sources) {
			const done = await useLogin(source).then(
				() => true,
				() => false,
			);
			if (done)
				writeAutoRecord(input.userData, {
					...readAutoRecord(input.userData),
					[source]: true,
				});
		}
	};
	/** What local chats need here: looked for at start and on "Check again". */
	const lookForRequirements = async () => {
		[claudeCode, git, logins] = await Promise.all([
			claudeCodeInstalled({ env }),
			gitVersion(env),
			detectLogins({ env }),
		]);
		claudeSignedIn = claudeCode ? await claudeCodeSignedIn({ env }) : null;
		gitBash = process.platform !== "win32" || localShell("win32", env) !== null;
		await useFoundLogins();
		// Claude Code found (or gone) changes what the web list may offer.
		if (worker) updateRunner();
		else broadcast();
		return state();
	};
	const broadcast = () => {
		onChange?.();
		const current = state();
		for (const window of BrowserWindow.getAllWindows()) {
			const contents = window.webContents;
			if (!contents.isDestroyed() && input.isAppUrl(contents.getURL()))
				contents.send(CHANNELS.localState, current);
		}
	};

	/**
	 * The device identity the app's own requests carry, so the server can tell
	 * a request from this computer's app from one by a browser, a phone or
	 * another computer ("Let my other devices start chats here", remote-starts.ts).
	 * Added by the main process, never readable by the page; read from the
	 * keychain once per pairing change.
	 */
	let identityHeader: string | null | undefined;
	const requestIdentity = () => {
		if (identityHeader === undefined)
			identityHeader = store.device()?.identity ?? null;
		return identityHeader;
	};
	session.defaultSession.webRequest.onBeforeSendHeaders(
		{ urls: [`${input.appOrigin}/*`] },
		(details, callback) => {
			const identity = requestIdentity();
			const fromAppPage =
				details.webContents && !details.webContents.isDestroyed()
					? input.isAppUrl(details.webContents.getURL())
					: false;
			callback(
				identity && fromAppPage
					? {
							requestHeaders: {
								...details.requestHeaders,
								"x-ytimesy-device": identity,
							},
						}
					: { requestHeaders: details.requestHeaders },
			);
		},
	);

	/** The runner's Claude Code processes: kept for commands they left running (a dev server), or of turns running now. */
	let claudePids: ClaudePids = { parked: [], running: [] };
	/** Ends them if this app is gone without doing it. */
	const leftoverGuard = createLeftoverGuard();
	/** They end with the runner, also when it has no time left to do it itself; a replaced runner finishes its turns first. */
	const endClaudePids = (which: "parked" | "all") => {
		const { parked, running } = claudePids;
		for (const pid of which === "all" ? [...parked, ...running] : parked)
			try {
				if (process.platform === "win32")
					execFile("taskkill", ["/PID", String(pid), "/T", "/F"], () => {});
				else process.kill(-pid, "SIGTERM");
			} catch {
				// Ended already.
			}
		claudePids = { parked: [], running: [] };
	};

	const stopRunner = (which: "parked" | "all" = "parked") => {
		const old = worker;
		worker = null;
		endClaudePids(which);
		if (!old) return;
		old.postMessage({ type: "stop" } satisfies RunnerWorkerCommand);
		setTimeout(() => void old.terminate(), REPLACED_RUNNER_GRACE_MS).unref();
	};

	/** Keys and folders reach the running runner in place: no turn is cut off. */
	const updateRunner = () => {
		if (!worker) return startRunner();
		worker.postMessage({
			type: "update",
			...(store.device() ? { identity: store.device()?.identity } : {}),
			keys: store.keys(),
			folders: store.folders(),
			unguardedFolders: store.unguardedFolders(),
			capabilities: capabilities(),
			logins: computerLogins(),
		} satisfies RunnerWorkerCommand);
		broadcast();
		void refreshRepos();
	};
	/**
	 * Each folder's GitHub repository (`owner/name`), read from its git
	 * remotes and reported with the folder, so a cloud chat finds this
	 * computer's folder for its project. Re-reported once it changes.
	 */
	let repos: Record<string, string> = {};
	/** Why a login is missing from what this computer offers (states only): the local Super agent says it. */
	const computerLogins = (): ComputerLogins => {
		const providers = state().providers;
		return {
			claudeCode: !claudeCode
				? "missing"
				: claudeSignedIn === null
					? "unknown"
					: claudeSignedIn
						? "signed-in"
						: "signed-out",
			...(logins?.codexCli.login && !providers.includes("codex")
				? { codexCliUnusable: true }
				: {}),
		};
	};
	const capabilities = () => {
		const device = store.device();
		const account = device ? accountIdFromIdentity(device.identity) : null;
		// Local-only: nothing about this computer's folders (names, paths, repositories)
		// reaches the server, from the first heartbeat on (the mode is wanted before the
		// store's key is open, so this does not wait for the store).
		return capabilitiesFromState({
			...state(),
			repos,
			...(localOnlyWanted(account) ? { omitFolders: true } : {}),
		});
	};
	const refreshRepos = async () => {
		const entries = await Promise.all(
			store.folders().map(async (folder) => {
				const repository = await folderRepository(folder, env).catch(
					() => null,
				);
				return repository ? ([folder, repository] as const) : null;
			}),
		);
		const next = Object.fromEntries(
			entries.filter((entry): entry is readonly [string, string] => !!entry),
		);
		if (JSON.stringify(next) === JSON.stringify(repos)) return;
		repos = next;
		if (worker) updateRunner();
	};

	const startRunner = () => {
		runnerGaveUp = false;
		identityHeader = undefined;
		stopRunner();
		const device = store.device();
		if (!device) {
			runner = { status: "off", running: 0 };
			broadcast();
			return;
		}
		const localStore = localStoreFor(device);
		// Once per paired computer: does the server have this user on the rollout?
		if (rolloutAskedFor !== device.deviceId) {
			rolloutAskedFor = device.deviceId;
			void refreshServerRollout();
		}
		pushChatsState();
		const data: RunnerWorkerData = {
			edgeUrl: device.edgeUrl,
			identity: device.identity,
			keys: store.keys(),
			folders: store.folders(),
			unguardedFolders: store.unguardedFolders(),
			capabilities: capabilities(),
			logins: computerLogins(),
			name: os.hostname().slice(0, 120) || "Computer",
			platform: process.platform,
			version: input.appVersion,
			remoteReads: readCenter.remoteReads(),
			// Memory of chats on this computer: plain files in the app's folder.
			memoryDir: localMemoryDirectory(input.userData),
			worksInPlace: [modsDirectory(input.userData)],
			...(sealing ? { sealingKeys: sealing.keys() } : {}),
			...(env.YTIMESY_DEVICE_HUB === "0" ? { hub: false } : {}),
			...(localStore ? { localStore } : {}),
			...(localModelBaseUrl(env)
				? { modelBaseUrl: localModelBaseUrl(env) }
				: {}),
			...(devCodexBackend({ packaged: app.isPackaged, env })
				? {
						codexBackend: devCodexBackend({
							packaged: app.isPackaged,
							env,
						}),
					}
				: {}),
			...(devXaiBackend({ packaged: app.isPackaged, env })
				? { xaiBackend: devXaiBackend({ packaged: app.isPackaged, env }) }
				: {}),
			...(devMemoryLoadFile({ packaged: app.isPackaged, env })
				? {
						devMemoryLoadFile: devMemoryLoadFile({
							packaged: app.isPackaged,
							env,
						}),
					}
				: {}),
			...(devTurnSilentMs({ packaged: app.isPackaged, env })
				? {
						devTurnSilentMs: devTurnSilentMs({
							packaged: app.isPackaged,
							env,
						}),
					}
				: {}),
			...(devCrashRunnerFile({ packaged: app.isPackaged, env })
				? {
						devCrashFile: devCrashRunnerFile({ packaged: app.isPackaged, env }),
					}
				: {}),
			...(env.YTIMESY_LOCAL_POLL_MS
				? { pollMs: Number(env.YTIMESY_LOCAL_POLL_MS) }
				: {}),
		};
		const started = new Worker(path.join(__dirname, "local-runner.cjs"), {
			workerData: data,
		});
		worker = started;
		started.postMessage({
			type: "computer-enabled",
			enabled: input.computerEnabled?.() === true,
			available: input.computerAvailable?.() === true,
		} satisfies ComputerToWorker);
		started.postMessage({
			type: "plugin-tools",
			tools: pluginTools,
		} satisfies RunnerWorkerCommand);
		started.postMessage({
			type: "reply-renderers",
			renderers: replyRenderers,
		} satisfies RunnerWorkerCommand);
		void refreshRepos();
		started.on(
			"message",
			(message: RunnerWorkerMessage | BrowserToMain | ComputerToMain) => {
				// A replaced runner still finishes its turns, browser calls included.
				if (isBrowserToMain(message)) {
					input.browser?.(message, (answer) => started.postMessage(answer));
					return;
				}
				if (isComputerToMain(message)) {
					input.computer?.(message, (answer) => started.postMessage(answer));
					return;
				}
				// The Customize chat asks the app to check or picture its page.
				if (message.type === "customize-call") {
					const answer = (outcome: {
						ok: boolean;
						value?: unknown;
						error?: string;
					}) =>
						started.postMessage({
							type: "customize-answer",
							id: message.id,
							...outcome,
						} satisfies RunnerWorkerCommand);
					const run = input.customize;
					if (!run) answer({ ok: true, value: null });
					else
						run({
							op: message.op,
							turnId: message.turnId,
							...(message.tool ? { tool: message.tool } : {}),
							...(message.screens ? { screens: message.screens } : {}),
							...(message.inspect ? { inspect: message.inspect } : {}),
						}).then(
							(value) => answer({ ok: true, value }),
							(error: unknown) =>
								answer({
									ok: false,
									error:
										error instanceof Error
											? error.message
											: "The self-check failed.",
								}),
						);
					return;
				}
				// A chat's html_preview: the app draws the page in a hidden window.
				if (message.type === "html-preview-call") {
					const draw = input.htmlPreview;
					const reply = (
						outcome:
							| { ok: true; value: HtmlPreviewCapture }
							| { ok: false; error: string },
					) =>
						started.postMessage({
							type: "html-preview-answer",
							id: message.id,
							...outcome,
						} satisfies RunnerWorkerCommand);
					if (!draw) reply({ ok: false, error: "No window to draw in." });
					else
						draw({
							html: message.html,
							mode: message.mode,
							width: message.width,
						}).then(
							(value) => reply({ ok: true, value }),
							(error: unknown) =>
								reply({
									ok: false,
									error:
										error instanceof Error
											? error.message
											: "The page could not be drawn.",
								}),
						);
					return;
				}
				// A chat called a full-access plugin's tool: the app runs it in the plugin's process.
				if (message.type === "plugin-call") {
					const answer = (outcome: {
						ok: boolean;
						value?: string;
						error?: string;
					}) =>
						started.postMessage({
							type: "plugin-call-answer",
							id: message.id,
							...outcome,
						} satisfies RunnerWorkerCommand);
					const run = input.pluginCall;
					if (!run)
						answer({ ok: false, error: "Full-access plugins are off." });
					else
						run(message.name, message.input, message.cwd).then(
							(value) => answer({ ok: true, value }),
							(error: unknown) =>
								answer({
									ok: false,
									error:
										error instanceof Error
											? error.message
											: "The plugin failed.",
								}),
						);
					return;
				}
				if (message.type === "renew-grok") {
					const answer = (outcome: {
						login?: string;
						expired?: boolean;
						error?: string;
					}) =>
						started.postMessage({
							type: "renew-grok-answer",
							id: message.id,
							...outcome,
						} satisfies RunnerWorkerCommand);
					grok.renew(message.refreshToken).then(
						(login) => answer({ login: xaiLoginJson(login) }),
						(error: unknown) =>
							answer({
								expired: error instanceof XaiLoginExpired,
								error:
									error instanceof Error
										? error.message
										: "The Grok sign-in could not be renewed.",
							}),
					);
					return;
				}
				if (worker !== started) return;
				if (message.type === "read-approval") {
					void readCenter
						.decide(message.viewer, (ms) =>
							started.postMessage({
								type: "read-approval-hold",
								id: message.id,
								ms,
							} satisfies RunnerWorkerCommand),
						)
						.then((decision) =>
							started.postMessage({
								type: "read-approval-answer",
								id: message.id,
								allow: decision === "allow",
							} satisfies RunnerWorkerCommand),
						);
					return;
				}
				if (message.type === "move-confirm") {
					const summary = message.summary;
					void confirmMove({
						autoAccept: devAutoConfirm({ packaged: app.isPackaged, env }),
						devAnswer: devMoveAnswer({ packaged: app.isPackaged, env }),
						show: ((options) => dialog.showMessageBox(options)) as Parameters<
							typeof confirmMove
						>[0]["show"],
						request: {
							branch: String(summary?.branch ?? ""),
							repository: String(summary?.repository ?? ""),
							newRepository: summary?.newRepository === true,
							files: Array.isArray(summary?.files)
								? summary.files.map(String)
								: [],
							secrets: Array.isArray(summary?.secrets)
								? summary.secrets.map(String)
								: [],
							historyItems: Number(summary?.historyItems) || 0,
							messagesHaveKeys: summary?.messagesHaveKeys === true,
						},
					})
						.catch(() => false)
						.then((allow) =>
							started.postMessage({
								type: "move-confirm-answer",
								id: message.id,
								allow,
							} satisfies RunnerWorkerCommand),
						);
					return;
				}
				if (message.type === "claude-pids") {
					claudePids = message.pids;
					leftoverGuard.watch([...claudePids.parked, ...claudePids.running]);
					return;
				}
				if (message.type === "read-log") {
					readCenter.log(message.entry);
					return;
				}
				// A store read's answer: chats-bridge.ts is listening for it.
				if (message.type === "chats-reply") return;
				if (message.type === "store-set-aside") {
					try {
						recordStoreNotice(message.directory, {
							at: new Date().toISOString(),
							restored: message.restored,
						});
					} catch {
						// The log below still records it.
					}
					input.reportStoreReset?.(message.restored);
					void showStoreNotice(message.directory, (options) =>
						dialog.showMessageBox(options),
					).catch(() => undefined);
					return;
				}
				if (message.type === "store-write-failed") {
					// The turn went on; the diagnostics log keeps the class (never the text).
					input.reportFailure?.(undefined, "StoreWriteFailedError");
					return;
				}
				if (message.type === "folder-check") {
					input.reportFolderCheck?.(message.check);
					return;
				}
				if (message.type === "turn-failed") {
					input.report("local_turn_failed", message.errorClass);
					input.reportFailure?.(undefined, message.errorClass);
					return;
				}
				if (message.type === "turn-progress") {
					input.onTurnProgress?.(message.event);
					if (message.event.settled) input.onTurnSettled?.(message.event);
					// Only the app's own windows (the page the user is in), never the
					// built-in browser or any other contents.
					for (const window of BrowserWindow.getAllWindows()) {
						const contents = window.webContents;
						if (!contents.isDestroyed() && input.isAppUrl(contents.getURL()))
							contents.send(CHANNELS.localTurnProgress, message.event);
					}
					return;
				}
				if (message.type === "save-login") {
					// Only a sign-in provider's login, and only one already signed in.
					const held = store.keys()[message.provider];
					if (isLocalSignInProvider(message.provider) && held)
						void store
							.setKey(message.provider, message.login)
							// A renewed sign-in can read its model list when due.
							.then(() => codexModels.refresh())
							.catch(() => undefined);
					return;
				}
				if (message.state.rejected && store.device()) {
					// The edge no longer accepts this identity: unpair once (with no
					// device there is no runner, so no loop) and say why.
					unpairedNote = message.state.message;
					store.unpair();
					startRunner();
					return;
				}
				const next: typeof runner = {
					status:
						message.state.status === "running"
							? "running"
							: message.state.status === "refused"
								? "refused"
								: "off",
					running: message.state.running,
					...(message.state.message ? { message: message.state.message } : {}),
				};
				if (next.status !== runner.status)
					input.report(
						next.status === "refused"
							? "local_runner_refused"
							: "local_runner_started",
					);
				runner = next;
				broadcast();
			},
		);
		started.on("error", (error) => {
			if (worker !== started) return;
			endClaudePids("all");
			input.report("local_turn_failed", errorClassOf(error));
			input.reportFailure?.(error);
			worker = null;
			const now = Date.now();
			runnerCrashes = runnerCrashes.filter((at) => now - at < 10 * 60_000);
			if (runnerCrashes.length < 3) {
				runnerCrashes.push(now);
				// A new epoch: the next runner's store settles the turns the dead one
				// left running, so no chat stays "working" with nobody working it.
				launchEpoch = crypto.randomUUID();
				// The page shows Reconnecting, not Working, until the new runner is up.
				runner = { status: "off", running: 0, restarting: true };
				broadcast();
				const delay = devRunnerRestartDelayMs({
					packaged: app.isPackaged,
					env,
				});
				if (delay) setTimeout(startRunner, delay).unref();
				else startRunner();
				return;
			}
			runnerGaveUp = true;
			runner = {
				status: "off",
				running: 0,
				message:
					"The local runner stopped. It restarts when you reopen the app.",
			};
			broadcast();
		});
	};

	/** The native question (main process): a page cannot click it. */
	const confirmWith = (event: IpcMainInvokeEvent) => ({
		autoAccept: devAutoConfirm({ packaged: app.isPackaged, env: process.env }),
		show: ((options) => {
			const window = BrowserWindow.fromWebContents(event.sender);
			return window
				? dialog.showMessageBox(window, options)
				: dialog.showMessageBox(options);
		}) as Parameters<typeof confirmPush>[0]["show"],
	});

	const handle = <T>(
		channel: string,
		run: (event: IpcMainInvokeEvent, value: unknown) => Promise<T> | T,
	) =>
		ipcMain.handle(channel, async (event, value: unknown) => {
			input.fromApp(event);
			return run(event, value);
		});

	// The page's reads of the local chat store (phase 2), through handle() like
	// every other bridge call, so only the app's own page is answered. The
	// preload always exposes `chats`; THIS side decides when it answers
	// (chatsGate), from the server's rollout and the store being open, never from
	// anything the page says.
	handle(CHANNELS.chatsState, () => chatsGate());
	// (the reads)
	// The runner answers only while the store is open for this user (the server
	// has them on the rollout, or a development flag forces it, or the store is
	// already here); otherwise every read is a miss and the page reads the server.
	const chats = createChatsCall(() => (chatsGate().active ? worker : null), {
		onSendStalled: (errorClass) => input.reportFailure?.(undefined, errorClass),
		holdSend: devHoldSends({ packaged: app.isPackaged, env: process.env }),
		expectWorker: () => chatsGate().active && !runnerGaveUp,
		waitForWorkerMs: 10_000,
	});
	const object = (value: unknown) =>
		value && typeof value === "object" ? value : {};
	handle(CHANNELS.chatsList, () => chats({ op: "list" }));
	// An imported chat whose history is not in yet is read first, so opening it
	// shows it (the page is answered once it is in, or after a few seconds with
	// the line that says it is loading).
	const settledImports = new Set<string>();
	const historyFirst = async (value: unknown, waitMs: number) => {
		const chatId = (object(value) as { chatId?: unknown }).chatId;
		if (typeof chatId !== "string" || settledImports.has(chatId)) return;
		try {
			const states = await chats({ op: "import-states", ids: [chatId] });
			if (
				!states ||
				typeof states !== "object" ||
				(states as Record<string, string>)[chatId] !== "pending"
			) {
				settledImports.add(chatId);
				return;
			}
			await Promise.race([
				importer.prioritize(chatId),
				new Promise((resolve) => setTimeout(resolve, waitMs)),
			]);
		} catch {
			// The page is answered from what the store holds.
		}
	};
	handle(CHANNELS.chatsPage, async (_event, value) => {
		await historyFirst(value, 10_000);
		return chats({ ...object(value), op: "page" });
	});
	handle(CHANNELS.chatsSince, async (_event, value) => {
		await historyFirst(value, 10_000);
		return chats({ ...object(value), op: "since" });
	});
	handle(CHANNELS.chatsDetail, (_event, value) =>
		chats({ ...object(value), op: "detail" }),
	);
	handle(CHANNELS.chatsBlob, (_event, value) =>
		chats({ op: "blob", hash: value }),
	);
	handle(CHANNELS.chatsSearch, (_event, value) =>
		chats({ ...object(value), op: "search" }),
	);
	handle(CHANNELS.chatsRememberView, (_event, value) =>
		chats({ ...object(value), op: "remember" }),
	);
	handle(CHANNELS.chatsHide, (_event, value) =>
		chats({ ...object(value), op: "hide" }),
	);
	handle(CHANNELS.chatsRename, (_event, value) =>
		chats({ ...object(value), op: "rename" }),
	);
	handle(CHANNELS.chatsMoveToComputer, (_event, value) =>
		chats({ ...object(value), op: "move-to-computer" }),
	);
	handle(CHANNELS.chatsUsage, () => chats({ op: "usage" }));
	handle(CHANNELS.chatsProjects, () => chats({ op: "projects" }));
	handle(CHANNELS.chatsAddProject, (_event, value) =>
		chats({ ...object(value), op: "add-project" }),
	);
	handle(CHANNELS.chatsRemoveProject, (_event, value) =>
		chats({ ...object(value), op: "remove-project" }),
	);
	handle(CHANNELS.chatsSetProjectY2, (_event, value) =>
		chats({ ...object(value), op: "set-project-y2" }),
	);
	handle(CHANNELS.chatsSuperAgent, (_event, value) =>
		chats({ change: value, op: "super-agent" }),
	);
	handle(CHANNELS.chatsQueued, (_event, value) =>
		chats({ ...object(value), op: "queued" }),
	);
	handle(CHANNELS.chatsStop, (_event, value) =>
		chats({ ...object(value), op: "stop" }),
	);
	handle(CHANNELS.chatsWakes, (_event, value) =>
		chats({ ...object(value), op: "wakes" }),
	);
	handle(CHANNELS.chatsReady, (_event, value) =>
		chats({ ...object(value), op: "ready" }),
	);
	handle(CHANNELS.chatsSend, async (_event, value) => {
		// A new chat's first send goes local only while the server agrees: the
		// server refuses a content-free first message otherwise.
		if (
			(object(value) as { newChat?: unknown }).newChat &&
			!chatsGate().newChats
		)
			return { started: false, reason: "rollout-off" };
		// Whatever the page sent as `imported` or `importId` is dropped: a
		// session becomes a chat only through the adopt call.
		const {
			importId: _id,
			imported: _dropped,
			...rest
		} = object(value) as Record<string, unknown>;
		// A chat the bulk import listed continues with its history: read it first.
		await historyFirst(rest, AGENT_READ_BUDGET_MS);
		const answer = await chats({
			...rest,
			op: "send",
		});
		// Why a send did not start here (a name from a fixed list, no content).
		const reason = (answer as { started?: boolean; reason?: unknown } | null)
			?.started
			? undefined
			: (answer as { reason?: unknown } | null)?.reason;
		if (reason !== undefined)
			console.info(`[local-send] app declined: ${String(reason).slice(0, 40)}`);
		return answer;
	});
	// "Continue a session": the coding agents' sessions on this computer, listed
	// read only in worker threads with a time budget. The answer carries titles
	// (content) and goes only to the page that asked; nothing here reaches the
	// server. A fixture home is honoured in development only.
	const sessionsHome =
		!app.isPackaged && env.YTIMESY_AGENT_SESSIONS_HOME?.trim()
			? env.YTIMESY_AGENT_SESSIONS_HOME.trim()
			: os.homedir();
	const readerFile = path.join(__dirname, "agent-sessions-worker.cjs");
	// A reader process kept ready while the list is in use: choosing a session then
	// does not wait for a process to start.
	const spareReader = createSpareReader(() => startUtilityReader(readerFile));
	const agentSessions = createAgentSessionService({
		home: sessionsHome,
		discover: (tool) =>
			discoverInWorker({
				file: path.join(__dirname, "agent-sessions-worker.cjs"),
				home: sessionsHome,
				tool,
			}),
		read: (ref) =>
			readInWorker({
				file: readerFile,
				launch: () => spareReader.take(),
				home: sessionsHome,
				ref,
			}),
		planFolder: (folder) => planChatFolder(folder),
		// The list the window just showed is the one Import uses (a scan of a large
		// home takes a couple of seconds); Refresh asks for a new one.
		ttlMs: 120_000,
	});
	// What the store says of imported chats, as maps (a store that is off throws).
	const importSyncInfo = async (ids: readonly string[]) => {
		const answer = await chats({ op: "import-sync-info", ids });
		if (!answer || typeof answer !== "object" || "local" in answer)
			throw new Error("store off");
		return new Map(Object.entries(answer as Record<string, CopyInfo>));
	};
	const importCopies = async () => {
		const answer = await chats({ op: "import-copies" });
		if (!answer || typeof answer !== "object" || "local" in answer)
			throw new Error("store off");
		return new Map(Object.entries(answer as Record<string, SessionCopies>));
	};
	handle(CHANNELS.localAgentSessions, (_event, value) => {
		// Sessions are continued only with local storage on: their history is
		// never written to the server.
		if (!chatsGate().active)
			throw new Error("Turn on local storage to continue sessions here.");
		return agentSessions
			.list(parseAgentSessionsRequest(value))
			.then(async (answer) => {
				// A session whose chat was continued here and whose original went on
				// is marked, so its row can offer a second chat. Without the store's
				// answer the list is as it was.
				try {
					const [info, copies] = await Promise.all([
						importSyncInfo(
							answer.sessions.map((session) => importedChatId(session.id)),
						),
						importCopies(),
					]);
					return {
						...answer,
						sessions: markNewer({
							sessions: answer.sessions,
							chatIdOf: importedChatId,
							info,
							copies,
						}),
					};
				} catch {
					return answer;
				}
			})
			.finally(() => spareReader.prewarm());
	});
	handle(CHANNELS.localAgentSessionsPrepare, (_event, value) => {
		if (!chatsGate().active)
			throw new Error("Turn on local storage to continue sessions here.");
		return agentSessions.prepare(value).then((answer) => {
			// Choosing a session is the person's say-so for its folder: one that exists
			// (and is no system folder, drive root or home folder) is allowed now, with
			// no Finder step; one the first message will create is allowed too.
			if (answer.ok) {
				const folder = answer.prepared.folder;
				const safe =
					answer.prepared.folderGone ||
					(planChatFolder(folder).kind === "exists" &&
						path.resolve(folder) !== path.resolve(os.homedir()));
				if (safe) {
					// Already allowed (the usual case: a session of a project): nothing to tell the runner.
					if (!store.folders().includes(folder)) {
						store.addFolder(folder);
						updateRunner();
					}
					return {
						...answer,
						prepared: { ...answer.prepared, folderAllowed: true },
					};
				}
			}
			return answer;
		});
	});
	// A chosen session becomes a chat now: the bulk import's chat id and store
	// writes (a stub, then the history), so one already imported is the same
	// chat and nothing is written twice.
	handle(CHANNELS.localAgentSessionsAdopt, async (_event, value) => {
		if (!chatsGate().active)
			throw new Error("Turn on local storage to continue sessions here.");
		// A plain id, or the id with `asNew` ("Import as new chat").
		const request =
			value && typeof value === "object"
				? (value as { importId?: unknown; asNew?: unknown })
				: { importId: value };
		const taken =
			typeof request.importId === "string"
				? agentSessions.take(request.importId)
				: undefined;
		if (!taken)
			return {
				ok: false,
				message: "That session is not ready any more. Choose it again.",
			};
		const made = ensureChatFolder(taken.folder);
		if (!made.ok) return { ok: false, message: made.message };
		const failed = {
			ok: false,
			message: "Could not import that session. Try again.",
		};
		// The chats this session already is: its own, and the newest second one.
		const ownId = importedChatId(taken.sessionKey);
		const [own, copies] = await Promise.all([
			importSyncInfo([ownId]),
			importCopies(),
		]);
		const primary = own.get(ownId);
		const plan = planAdopt({
			asNew: request.asNew === true,
			originalUpdatedAt: taken.originalUpdatedAt,
			...(primary ? { primary: { ...primary, chatId: ownId } } : {}),
			...(copies.has(taken.sessionKey)
				? { copies: copies.get(taken.sessionKey) }
				: {}),
		});
		if (plan.do === "open")
			return { ok: true, chatId: plan.chatId, folder: taken.folder };
		const history = {
			turnId: crypto.randomUUID(),
			items: taken.items,
			messages: taken.messages,
			title: taken.title,
			model: taken.model ?? null,
			// The moment the read began: the chat is never behind its own content.
			readAt: taken.readAt,
		};
		if (plan.do === "refresh") {
			// Untouched: read again in place (the store checks that once more itself).
			const answer = await chats({
				op: "import-refresh",
				chatId: plan.chatId,
				...history,
				originalUpdatedAt: taken.originalUpdatedAt,
			});
			return answer === "written" ||
				answer === "unchanged" ||
				answer === "continued"
				? { ok: true, chatId: plan.chatId, folder: taken.folder }
				: failed;
		}
		if (plan.do === "copy") {
			// A second chat with an id of its own: the first is not read or written.
			const copyId = crypto.randomUUID();
			const answer = await chats({
				op: "import-copy",
				chatId: copyId,
				sessionKey: taken.sessionKey,
				...history,
				source: taken.source,
				folder: taken.folder,
				originalUpdatedAt: taken.originalUpdatedAt,
			});
			return answer === "written"
				? { ok: true, chatId: copyId, folder: taken.folder }
				: failed;
		}
		const chatId = importedChatId(taken.sessionKey);
		const states = await chats({ op: "import-states", ids: [chatId] });
		const state =
			states && typeof states === "object"
				? (states as Record<string, string>)[chatId]
				: undefined;
		if (state !== "ready") {
			if (!state)
				await chats({
					op: "import-stubs",
					stubs: [
						{
							chatId,
							sessionKey: taken.sessionKey,
							title: taken.title,
							source: taken.source,
							folder: taken.folder,
							originalUpdatedAt: taken.originalUpdatedAt,
						},
					],
				});
			const written = await chats({
				op: "import-history",
				chatId,
				turnId: crypto.randomUUID(),
				items: taken.items,
				messages: taken.messages,
				title: taken.title,
				model: taken.model ?? null,
				readAt: taken.readAt,
			});
			if (written !== "written" && written !== "exists")
				return {
					ok: false,
					message: "Could not import that session. Try again.",
				};
		}
		return { ok: true, chatId, folder: taken.folder };
	});
	// The bulk import of every listed session as local chats: a background job
	// (one session at a time, a reader process each, yielding between), content
	// only into the local store. Nothing here reaches the server.
	const importRunningFile = path.join(input.userData, "session-import-running");
	// Up to four histories are read at once (fewer on a small machine), in reader
	// processes that stay for the run (one more is kept free for the chat the
	// person opens), then end when idle.
	const IMPORT_READERS = Math.min(
		4,
		Math.max(2, os.availableParallelism() - 2),
	);
	const readerPool = createReaderPool({
		launch: () =>
			startUtilityReader(path.join(__dirname, "agent-sessions-worker.cjs")),
		size: IMPORT_READERS + 1,
		maxJobsPerProcess: 20,
		budgetMs: AGENT_READ_BUDGET_MS,
		idleMs: 3000,
	});
	// The page is told at most four times a second while the job runs.
	let importStatusTimer: ReturnType<typeof setTimeout> | undefined;
	let importStatusLatest: unknown;
	const sendImportStatus = (status: { phase?: string }) => {
		importStatusLatest = status;
		if (status.phase !== "running") {
			clearTimeout(importStatusTimer);
			importStatusTimer = undefined;
			sendToApp(CHANNELS.localAgentSessionsImportProgress, status);
			return;
		}
		if (importStatusTimer) return;
		importStatusTimer = setTimeout(() => {
			importStatusTimer = undefined;
			sendToApp(CHANNELS.localAgentSessionsImportProgress, importStatusLatest);
		}, 250);
	};
	const importer = createSessionImporter({
		list: () => agentSessions.list(),
		ref: (id) => agentSessions.ref(id),
		read: (ref) =>
			readerPool.run(
				{ kind: "read", home: sessionsHome, ref },
				{ heavy: isHeavyRead(ref) },
			),
		states: async (ids) => {
			const answer = await chats({ op: "import-states", ids });
			if (!answer || typeof answer !== "object" || "local" in answer)
				throw new Error("store off");
			return new Map(
				Object.entries(answer as Record<string, string>).map(([id, state]) => [
					id,
					state as "pending" | "missing" | "ready",
				]),
			);
		},
		stubs: async (stubs) => {
			const answer = await chats({ op: "import-stubs", stubs });
			if (typeof answer !== "number") throw new Error("store off");
		},
		history: async (history) => {
			const answer = await chats({ op: "import-history", ...history });
			if (answer === "written" || answer === "exists" || answer === "absent")
				return answer;
			throw new Error("store off");
		},
		missing: async (chatId) => {
			await chats({ op: "import-missing", chatId });
		},
		concurrency: IMPORT_READERS,
		yieldNow: () => new Promise((resolve) => setTimeout(resolve, 10)),
		persist: {
			load: () => fs.existsSync(importRunningFile),
			save: (running) => {
				try {
					if (running) fs.writeFileSync(importRunningFile, "1");
					else fs.rmSync(importRunningFile, { force: true });
				} catch {
					// Without the marker a quit simply does not resume: the card offers the rest.
				}
			},
		},
		onStatus: sendImportStatus,
		exclude: (key) => sessionSync.removed(key),
		refreshHistory: async (history) => {
			const answer = await chats({ op: "import-refresh", ...history });
			if (
				answer === "written" ||
				answer === "unchanged" ||
				answer === "continued" ||
				answer === "absent"
			)
				return answer;
			throw new Error("store off");
		},
		// The first manual import to finish turns the automatic sync on.
		onRunEnd: ({ scoped, cancelled }) => {
			if (!scoped && !cancelled)
				void sessionSync.firstImportFinished().catch(() => undefined);
		},
	});
	// Keeps the sessions up to date by itself (session-sync.ts): cheap file
	// stats, the list only when something changed, the importer's one queue.
	const syncStateFile = path.join(input.userData, "session-sync.json");
	const syncTargets = sessionWatchTargets(sessionsHome);
	const sessionSync = createSessionSync({
		loadState: () => {
			try {
				return fs.readFileSync(syncStateFile, "utf8");
			} catch {
				return null;
			}
		},
		saveState: (text) => {
			const temporary = `${syncStateFile}.tmp`;
			fs.writeFileSync(temporary, text, { mode: 0o600 });
			fs.renameSync(temporary, syncStateFile);
		},
		snapshot: () => snapshotTargets(syncTargets),
		listFresh: () => agentSessions.list({ refresh: true }),
		chatIdOf: importedChatId,
		syncInfo: importSyncInfo,
		copies: importCopies,
		run: (scope) => importer.sync(scope),
		now: () => Date.now(),
		conditions: () => ({
			localActive: chatsGate().active,
			onBattery: powerMonitor.isOnBatteryPower(),
			constrained: ["serious", "critical"].includes(
				powerMonitor.getCurrentThermalState(),
			),
		}),
		onStatus: (status) =>
			sendToApp(CHANNELS.localAgentSessionsSyncProgress, status),
	});
	onStoreActive = () => void importer.resume().catch(() => undefined);
	const importHandle = (
		channel: string,
		run: (event: IpcMainInvokeEvent, value: unknown) => Promise<unknown>,
	) =>
		handle(channel, (event, value) => {
			if (!chatsGate().active)
				throw new Error("Turn on local storage to import sessions here.");
			return run(event, value);
		});
	importHandle(CHANNELS.localAgentSessionsImportStatus, () =>
		importer.status(),
	);
	importHandle(CHANNELS.localAgentSessionsImportStart, () => importer.start());
	importHandle(CHANNELS.localAgentSessionsImportCancel, () =>
		importer.cancel(),
	);
	importHandle(CHANNELS.localAgentSessionsSyncStatus, async () =>
		sessionSync.status(),
	);
	importHandle(CHANNELS.localAgentSessionsSyncSet, (_event, value) =>
		sessionSync.setEnabled(value === true),
	);
	importHandle(CHANNELS.localAgentSessionsSyncNudge, async (_event, value) => {
		const { trigger, visible } = object(value) as {
			trigger?: unknown;
			visible?: unknown;
		};
		if (trigger !== "start" && trigger !== "focus" && trigger !== "tick")
			return { ran: false, why: "bad" };
		return sessionSync.check(trigger, visible === true);
	});
	handle(CHANNELS.localStatus, () => state());
	handle(CHANNELS.localPair, async (event, value) => {
		const pairing = value as DevicePairing;
		let edge: string;
		try {
			edge = new URL(pairing?.edgeUrl).origin;
		} catch {
			throw new Error("Invalid edge.");
		}
		if (!input.allowEdge(edge))
			throw new Error("This computer pairs only with ytimesy.");
		// The app pairs its own computer by itself (first run, an expired
		// identity, a different account) and renews its identity quietly. Only
		// a pairing that REPLACES another computer's is asked about.
		const replacing =
			store.device() !== null && store.device()?.deviceId !== pairing.deviceId;
		if (replacing && !(await confirmPair({ ...confirmWith(event), edge })))
			throw new Error("Pairing was cancelled.");
		const before = store.device();
		await store.pair(pairing);
		unpairedNote = undefined;
		// The page sends this computer's pairing again on every load and renewal:
		// the runner takes it in place. A new runner would not know the turns
		// running in the old one, so Stop could not reach them.
		if (runner.status !== "refused" && samePairing(before, store.device())) {
			identityHeader = undefined;
			updateRunner();
		} else startRunner();
		return state();
	});
	handle(CHANNELS.localUnpair, (_event, reason) => {
		unpairedNote =
			typeof reason === "string" && reason.trim()
				? reason.trim().slice(0, 200)
				: undefined;
		store.unpair();
		startRunner();
		return state();
	});
	// The person's choice (Turn off, or a computer they removed): it stays off
	// until they turn it on; nothing pairs it again by itself.
	handle(CHANNELS.localTurnOff, (_event, reason) => {
		unpairedNote =
			typeof reason === "string" && reason.trim()
				? reason.trim().slice(0, 200)
				: undefined;
		store.turnOff();
		startRunner();
		return state();
	});
	// Who may use this computer's chats from elsewhere: the running runner takes
	// it at once (an open stream to another device ends, device-live-reads.ts).
	handle(CHANNELS.localSetChatAccess, (_event, value) => {
		const { allowed, askFirst } = (value ?? {}) as {
			allowed?: unknown;
			askFirst?: unknown;
		};
		if (typeof askFirst === "boolean") readCenter.setAskFirst(askFirst);
		if (typeof allowed === "boolean") {
			readCenter.setRemoteReads(allowed);
			worker?.postMessage({
				type: "read-access",
				remoteReads: allowed,
			} satisfies RunnerWorkerCommand);
		}
		broadcast();
		return state();
	});
	handle(CHANNELS.localSetKey, async (_event, value) => {
		const { provider, key } = (value ?? {}) as {
			provider?: unknown;
			key?: unknown;
		};
		if (!isLocalProvider(provider)) throw new Error("Unknown provider.");
		// A plan's login is written by the app's own sign-in, never by a page.
		if (isLocalSignInProvider(provider) || isLocalCliProvider(provider))
			throw new Error("Sign in to that plan from Settings › This computer.");
		await store.setKey(provider, typeof key === "string" ? key : null);
		if (provider === "xai") grok.cancel();
		updateRunner();
		if (provider === "xai") newGrokLogin();
		return state();
	});
	handle(CHANNELS.localAddFolder, async (event) => {
		const window = BrowserWindow.fromWebContents(event.sender);
		// Development only (scripts/desktop-dev.ts): a driven run has no one to
		// click the native folder dialog. Never in an installed build.
		const devFolder = devAddFolder({
			packaged: app.isPackaged,
			env: process.env,
		});
		if (devFolder) {
			const folder = store.addFolder(devFolder);
			updateRunner();
			return {
				folder,
				state: state(),
				access: await folderAccessNotice(folder),
			};
		}
		const picked = await (window
			? dialog.showOpenDialog(window, {
					title: "Choose a project folder for local chats",
					properties: ["openDirectory", "createDirectory"],
				})
			: dialog.showOpenDialog({
					properties: ["openDirectory", "createDirectory"],
				}));
		const chosen = picked.canceled ? undefined : picked.filePaths[0];
		if (!chosen) return { folder: null, state: state() };
		const folder = store.addFolder(chosen);
		updateRunner();
		// The dialog normally grants access; this says so when it did not.
		return { folder, state: state(), access: await folderAccessNotice(folder) };
	});
	const fakeMemory = devMemoryLoad({
		packaged: app.isPackaged,
		env: process.env,
	});
	handle(CHANNELS.localMemoryLoad, async (_event, value) => {
		const load = fakeMemory
			? fakeMemory()
			: await readMemoryLoad({ pids: claudePids });
		if (!load) return null;
		// Where the cloud would start: read here and now, only for a folder picked on this computer.
		const folder =
			typeof value === "string" ? store.allowedFolder(value) : null;
		const repository = folder
			? await folderRepository(folder, env).catch(() => null)
			: null;
		return { ...load, repository };
	});
	// A chat continued from a coding session: its first message allows its own
	// folder (read here from the store by chat id, never named by the page),
	// when that folder is still there and not too broad. See allow-chat-folder.ts.
	handle(CHANNELS.localAllowChatFolder, async (_event, value) => {
		const { chatId, withoutFiles } = (value ?? {}) as {
			chatId?: unknown;
			withoutFiles?: unknown;
		};
		if (typeof chatId !== "string") throw new Error("Invalid chat.");
		const result = await allowChatFolder({
			chatId,
			withoutFiles: withoutFiles === true,
			listChats: () => chats({ op: "list" }),
			addFolder: (folder) => store.addFolder(folder),
			scratchRoot: path.join(app.getPath("userData"), "no-folder"),
			access: (folder) => folderAccessNotice(folder),
		});
		if (result.ok) updateRunner();
		return result;
	});
	// A chat's recorded folder is not one this computer picked: whether it is
	// usable, not picked, or gone. The page only learns a word; no path comes back.
	handle(CHANNELS.localChatFolderStatus, (_event, value) => {
		if (typeof value !== "string" || !value) throw new Error("Invalid folder.");
		return chatFolderStatus(
			value,
			(folder) => store.allowedFolder(folder),
			(folder) => fs.existsSync(folder),
		);
	});
	// Choose that folder again with the native dialog. The person's pick is
	// allowed only after it is shown to be the chat's project (see
	// choose-chat-folder.ts); a path the page names is never allowed.
	handle(CHANNELS.localChooseChatFolder, async (event, value) => {
		const { folder, repository } = (value ?? {}) as {
			folder?: unknown;
			repository?: unknown;
		};
		if (typeof folder !== "string" || !folder)
			throw new Error("Invalid folder.");
		const window = BrowserWindow.fromWebContents(event.sender);
		const devPick = devPickChatFolder({
			packaged: app.isPackaged,
			env: process.env,
		});
		const roots = async (directory: string) =>
			(
				await runGit(
					directory,
					["rev-list", "--max-parents=0", "HEAD"],
					env,
				).catch(() => "")
			)
				.split("\n")
				.map((line) => line.trim())
				.filter(Boolean);
		const result = await chooseChatFolder({
			recordedFolder: folder,
			repository:
				typeof repository === "string" && /^[^/\s]+\/[^/\s]+$/.test(repository)
					? repository.toLowerCase()
					: null,
			pick: async (startAt) => {
				if (devPick) return devPick();
				const options = {
					title: "Choose this chat's project folder",
					properties: ["openDirectory" as const, "createDirectory" as const],
					...(startAt ? { defaultPath: startAt } : {}),
				};
				const picked = await (window
					? dialog.showOpenDialog(window, options)
					: dialog.showOpenDialog(options));
				return picked.canceled ? undefined : picked.filePaths[0];
			},
			check: (picked) => checkChatFolder(picked),
			repositoryOf: (directory) =>
				folderRepository(directory, env).catch(() => null),
			rootCommits: roots,
			exists: (directory) => fs.existsSync(directory),
			confirm: (picked) =>
				confirmChatFolder({ ...confirmWith(event), folder: picked }),
			addFolder: (picked) => store.addFolder(picked),
			addAlias: (recorded, picked) => {
				store.addFolderAlias(recorded, picked);
			},
		});
		if (result.status === "allowed") updateRunner();
		return result;
	});
	handle(CHANNELS.localRemoveFolder, (_event, value) => {
		if (typeof value !== "string") throw new Error("Invalid folder.");
		store.removeFolder(value);
		updateRunner();
		return state();
	});
	// The default-branch push guard is on unless the user turns it off here.
	handle(CHANNELS.localSetDefaultPushGuard, (_event, value) => {
		const { folder, guard } = (value ?? {}) as {
			folder?: unknown;
			guard?: unknown;
		};
		if (typeof folder !== "string" || typeof guard !== "boolean")
			throw new Error("Invalid folder.");
		const allowed = store.allowedFolder(folder);
		if (!allowed) throw new Error("This computer did not pick that folder.");
		store.setDefaultPushGuard(allowed, guard);
		updateRunner();
		return state();
	});
	handle(CHANNELS.localPushApproved, async (event, value) => {
		const input = (value ?? {}) as Record<string, unknown>;
		const text = (key: string) =>
			typeof input[key] === "string" ? (input[key] as string) : "";
		const sha = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
		const request = {
			owner: text("owner"),
			name: text("name"),
			branch: text("branch"),
			oldId: text("oldId"),
			newId: text("newId"),
		};
		if (
			!request.owner ||
			!request.name ||
			!request.branch ||
			!sha.test(request.oldId) ||
			!sha.test(request.newId)
		)
			throw new Error("Invalid push.");
		const allowed = store.allowedFolder(text("folder"));
		if (!allowed) throw new Error("This computer did not pick that folder.");
		if (!(await confirmPush({ ...confirmWith(event), request })))
			throw new Error("The push was cancelled.");
		return pushApprovedLocally(allowed, request);
	});
	handle(CHANNELS.localPushRequest, async (event, value) => {
		const input = (value ?? {}) as Record<string, unknown>;
		const text = (key: string) =>
			typeof input[key] === "string" ? (input[key] as string) : "";
		const action = text("action");
		if (!["status", "push", "always", "cancel"].includes(action))
			throw new Error("Invalid push request.");
		const allowed = store.allowedFolder(text("folder"));
		if (!allowed) throw new Error("This computer did not pick that folder.");
		const chatId = text("chatId");
		if (!/^[0-9a-f-]{36}$/i.test(chatId)) throw new Error("Invalid chat.");
		const worktree = await chatWorktreeDirectory(allowed, chatId);
		const gitDir = (
			await runGit(worktree, ["rev-parse", "--absolute-git-dir"])
		).trim();
		const id = text("requestId");
		if (action === "status") return localPushStatus(gitDir, id);
		if (action === "cancel")
			return answerLocalPush({
				gitDir,
				id,
				action: "cancel",
				push: async () => ({ answer: "failed", detail: "" }),
			});
		const state = await answerLocalPush({
			gitDir,
			id,
			action: "push",
			push: async (request) => {
				if (!(await confirmPush({ ...confirmWith(event), request })))
					throw new Error("The push was cancelled.");
				return pushApprovedLocally(allowed, request);
			},
		});
		// "Always allow": the folder's guard goes off once the push went, so the
		// project's agents push to its default branch without asking again.
		if (action === "always" && state.answer === "pushed") {
			store.setDefaultPushGuard(allowed, false);
			updateRunner();
		}
		return state;
	});
	handle(CHANNELS.localPushBranch, async (_event, value) => {
		const { folder, sessionId } = (value ?? {}) as {
			folder?: unknown;
			sessionId?: unknown;
		};
		if (
			typeof folder !== "string" ||
			typeof sessionId !== "string" ||
			!/^[0-9a-f-]{36}$/i.test(sessionId)
		)
			throw new Error("Invalid chat.");
		const allowed = store.allowedFolder(folder);
		if (!allowed) throw new Error("This computer did not pick that folder.");
		return { branch: await pushChatBranch(allowed, sessionId) };
	});
	handle(CHANNELS.localAdoptBranch, async (_event, value) => {
		const { folder, sessionId, branch } = (value ?? {}) as {
			folder?: unknown;
			sessionId?: unknown;
			branch?: unknown;
		};
		if (
			typeof folder !== "string" ||
			typeof branch !== "string" ||
			!branch ||
			branch.length > 255 ||
			typeof sessionId !== "string" ||
			!/^[0-9a-f-]{36}$/i.test(sessionId)
		)
			throw new Error("Invalid chat.");
		const allowed = store.allowedFolder(folder);
		if (!allowed) throw new Error("This computer did not pick that folder.");
		const repository = await folderRepository(allowed, env);
		const worktree = await adoptCloudBranch(
			allowed,
			sessionId,
			branch,
			repository ? { repository } : {},
			env,
		);
		return { branch: worktree.branch };
	});
	handle(CHANNELS.localRevealChat, async (_event, value) => {
		const { folder, sessionId } = (value ?? {}) as {
			folder?: unknown;
			sessionId?: unknown;
		};
		const directory = await chatWorktreeToReveal(
			(typeof folder === "string" && store.allowedFolder(folder)) || folder,
			sessionId,
			(picked) => store.allows(picked),
		);
		shell.showItemInFolder(directory);
	});
	// The Files tab: list, read and save, each answered only for the app's own page.
	registerChatFilesIpc({
		ipc: ipcMain,
		fromApp: input.fromApp,
		shell,
		allows: (picked) => store.allows(picked),
		allowedFolder: (picked) => store.allowedFolder(picked),
	});
	// Memory of chats on this computer: the Memory page and Settings read and
	// edit the app's own notes folder, each call answered only for the app's page.
	registerMemoryIpc({
		ipc: ipcMain,
		fromApp: input.fromApp,
		directory: localMemoryDirectory(input.userData),
	});
	// Claude Code: found, its version read, updated with one click after a native
	// question, or by itself when it is too old for a listed model. Nothing about
	// it leaves this computer; the newest version comes from npm's public registry.
	const sendToApp = (channel: string, value: unknown) => {
		for (const window of BrowserWindow.getAllWindows()) {
			const contents = window.webContents;
			if (!contents.isDestroyed() && input.isAppUrl(contents.getURL()))
				contents.send(channel, value);
		}
	};
	const toRunner = (command: RunnerWorkerCommand) =>
		worker?.postMessage(command);
	let autoUpdate: AutoUpdate | undefined;
	const firstAutoUpdate = claudeAutoUpdateFirstCheck(
		{ packaged: app.isPackaged, env },
		FIRST_CHECK_MS,
	);
	const cliTools = createCliTools({
		autoUpdate: () => autoUpdate?.view() ?? { on: false },
		env,
		claudeRouteBinary: () => claudeCodeBinary(env),
		latest: createLatest({
			base: devCliRegistry({ packaged: app.isPackaged, env }),
			cacheFile: path.join(input.userData, "cli-latest.json"),
		}),
		confirm: (request) =>
			confirmCliUpdate({
				autoAccept: devAutoConfirm({ packaged: app.isPackaged, env }),
				show: ((options) => {
					const window =
						BrowserWindow.getFocusedWindow() ??
						BrowserWindow.getAllWindows()[0];
					return window
						? dialog.showMessageBox(window, options)
						: dialog.showMessageBox(options);
				}) as Parameters<typeof confirmPush>[0]["show"],
				request,
			}),
		push: (state) => sendToApp(CHANNELS.localCliToolsState, state),
		progress: (progress) => sendToApp(CHANNELS.localCliToolsProgress, progress),
		// The picker's Claude Code and the web list read the new version at once.
		onUpdated: async () => {
			toRunner({ type: "claude-cli-updated", byItselfTo: null });
			await lookForRequirements();
		},
	});
	registerCliToolsIpc({
		ipc: ipcMain,
		fromApp: input.fromApp,
		manager: cliTools,
		setAutoUpdate: (on) => autoUpdate?.set(on),
	});
	const claudeNeeds = createClaudeNeeds({
		origin:
			devClaudeNeedsOrigin({ packaged: app.isPackaged, env }) ??
			input.appOrigin,
	});
	autoUpdate = createAutoUpdate({
		needs: claudeNeeds.read,
		file: path.join(input.userData, "cli-auto-update.json"),
		claude: async () =>
			(await cliTools.status()).tools.find((tool) => tool.id === "claude"),
		busy: () => runner.running > 0 || claudePids.running.length > 0,
		openElsewhere: () => claudeOpenHere(),
		turnedOff: () => updatesTurnedOff(env, env.HOME ?? os.homedir()),
		update: (guard) =>
			cliTools.updateClaude(guard, (on) =>
				toRunner({ type: "claude-cli-swap", on }),
			),
		updated: (version) => {
			toRunner({ type: "claude-cli-updated", byItselfTo: version });
			cliTools.publish();
			void lookForRequirements().catch(() => undefined);
		},
	});
	const checkClaudeVersion = async () => {
		const result = await autoUpdate?.check().catch(() => "failed" as const);
		const next = result === "waiting" ? WAITING_CHECK_MS : CHECK_EVERY_MS;
		setTimeout(
			checkClaudeVersion,
			app.isPackaged ? next : (firstAutoUpdate ?? next),
		).unref();
	};
	if (firstAutoUpdate !== null)
		setTimeout(checkClaudeVersion, firstAutoUpdate).unref();
	// Found in the background at start, so the first question answers at once.
	void cliTools.status().catch(() => undefined);
	// The ChatGPT plan's sign-in (device-codex.ts): the code is shown in the
	// page, approved at auth.openai.com, and finished here; the login goes to
	// the keychain and never to the page.
	let codexPolling: ReturnType<typeof setTimeout> | undefined;
	const codexState = state;
	/** ChatGPT's Codex backend, or the development one (devCodexBackend). */
	const codexFetch = () => {
		const base = devCodexBackend({ packaged: app.isPackaged, env });
		return base ? codexBackendFetch(base) : fetch;
	};
	/** The ChatGPT plan's list while the app stays open, once a day. */
	const codexModels = createCodexModels({
		key: () => store.keys().codex,
		readAt: () => store.planModelsReadAt("codex"),
		save: (models) => {
			store.setPlanModels("codex", models);
			if (worker) updateRunner();
			else broadcast();
		},
		fetch: codexFetch,
	});
	const refreshCodexModels = async () => {
		const login = store.keys().codex;
		if (!login) return;
		try {
			store.setPlanModels(
				"codex",
				await codexPlanModels(
					JSON.parse(login),
					(next) => store.setKey("codex", JSON.stringify(next)),
					codexFetch(),
				),
			);
			// The web list offers the plan's catalog as it now reads.
			if (worker) updateRunner();
			else broadcast();
		} catch {
			// The picker keeps the models it last read.
		}
	};
	handle(CHANNELS.localCodexSignIn, async () => {
		if (codexSignIn?.status === "pending") return codexState();
		clearTimeout(codexPolling);
		const pending = await startCodexSignIn();
		codexSignIn = {
			status: "pending",
			userCode: pending.userCode,
			verificationUrl: pending.verificationUrl,
		};
		const poll = async () => {
			const result = await pollCodexSignIn(pending).catch(
				(error: unknown) =>
					({
						status: "failed",
						message:
							error instanceof Error
								? error.message.slice(0, 200)
								: "ChatGPT sign-in failed.",
					}) as const,
			);
			if (result.status === "pending") {
				codexPolling = setTimeout(
					() => void poll(),
					pending.intervalSeconds * 1000,
				);
				return;
			}
			if (result.status === "connected") {
				await store.setKey("codex", JSON.stringify(result.login));
				codexSignIn = undefined;
				updateRunner();
				await refreshCodexModels();
			} else codexSignIn = result;
			broadcast();
		};
		codexPolling = setTimeout(
			() => void poll(),
			pending.intervalSeconds * 1000,
		);
		return codexState();
	});
	handle(CHANNELS.localCodexSignOut, async () => {
		clearTimeout(codexPolling);
		codexSignIn = undefined;
		await store.setKey("codex", null);
		updateRunner();
		return codexState();
	});
	handle(CHANNELS.localGrokSignIn, async () => {
		await grok.signIn();
		broadcast();
		return state();
	});
	// A sign-in nobody uses for weeks ends at xAI: it is renewed here every few
	// days, a little after the start and after a sleep (the network comes back first).
	const keepGrokSoon = () =>
		setTimeout(
			() => void grok.keepAlive(),
			60_000 + Math.random() * 60_000,
		).unref();
	keepGrokSoon();
	powerMonitor.on("resume", keepGrokSoon);
	const grokTimer = setInterval(
		() => void grok.keepAlive(),
		grokClock?.lookEveryMs ?? 60 * 60_000,
	);
	grokTimer.unref();
	void refreshCodexModels();
	void grokModels.refresh();
	// Each list is read again once a day; this only looks whether it is due.
	const planModelsTimer = setInterval(() => {
		void grokModels.refresh();
		void codexModels.refresh();
	}, 60 * 60_000);
	planModelsTimer.unref();
	handle(CHANNELS.localCheckClaudeCode, () => lookForRequirements());
	// "Use it" on a login found here: read now, kept in the keychain, never sent.
	handle(CHANNELS.localUseLogin, async (_event, value) => {
		const { source } = (value ?? {}) as { source?: unknown };
		await useLogin(source);
		// A login the person took into use stays out after they sign out of it.
		if (source === "codex-cli" || source === "grok-cli")
			writeAutoRecord(input.userData, {
				...readAutoRecord(input.userData),
				[source]: true,
			});
		return state();
	});
	void lookForRequirements();

	ipcMain.on(CHANNELS.localWake, (event) => {
		const url = event.senderFrame?.url;
		if (url && input.isAppUrl(url))
			worker?.postMessage({ type: "wake" } satisfies RunnerWorkerCommand);
	});

	startRunner();
	// Signing in to Claude Code happens in a terminal: when the window is back
	// in front and it was not signed in, ask again (at most every 5 s).
	let lastAuthLook = 0;
	const lookForClaudeSignIn = () => {
		if (!claudeCode || claudeSignedIn === true) return;
		if (Date.now() - lastAuthLook < 5_000) return;
		lastAuthLook = Date.now();
		void claudeCodeSignedIn({ env }).then((next) => {
			if (next === claudeSignedIn) return;
			claudeSignedIn = next;
			if (worker) updateRunner();
			else broadcast();
		});
	};
	app.on("browser-window-focus", lookForClaudeSignIn);
	// The server can turn the user on or off later: ask again now and then.
	const rolloutTimer = setInterval(
		() => void refreshServerRollout(),
		ROLLOUT_REFRESH_MS,
	);
	rolloutTimer.unref();
	return {
		stop: () => {
			app.off("browser-window-focus", lookForClaudeSignIn);
			clearInterval(rolloutTimer);
			clearInterval(planModelsTimer);
			clearInterval(grokTimer);
			powerMonitor.off("resume", keepGrokSoon);
			grok.cancel();
			stopRunner("all");
		},
		state,
		checkLocalStore,
		/** The switch changed: the runner's next turn is offered (or not) the computer tools. */
		computerEnabled: (enabled: boolean) =>
			worker?.postMessage({
				type: "computer-enabled",
				enabled,
			} satisfies ComputerToWorker),
		/** Whether this computer's person picked the folder (the Terminal tab's shell starts under it). */
		allowsFolder: (folder: string) => store.allows(folder),
		/**
		 * The app's own mods folder becomes a project folder for local chats (the
		 * person asked to customize the app): never a path the page names.
		 */
		/** The allowed plugins' tools changed: this computer's chats are offered these from their next step. */
		setPluginTools: (tools: readonly PluginToolOffer[]) => {
			pluginTools = tools;
			worker?.postMessage({
				type: "plugin-tools",
				tools,
			} satisfies RunnerWorkerCommand);
		},
		/** The running mods' reply-block renderers changed: this computer's local-only chats name them from their next turn. */
		setReplyRenderers: (renderers: readonly ReplyRenderer[]) => {
			replyRenderers = renderers;
			worker?.postMessage({
				type: "reply-renderers",
				renderers,
			} satisfies RunnerWorkerCommand);
		},
		allowModsFolder: () => {
			const folder = store.addFolder(modsDirectory(input.userData));
			updateRunner();
			return folder;
		},
	};
}
