/**
 * This computer's local-chat runner (docs/local-execution.md), off the main
 * process: it claims this device's turns from the edge and runs each with
 * ytimesy's harness (src/server/jobs/device-runner.ts). Its identity, keys
 * and folders come from the main process when it starts; the main process
 * restarts it when they change. It reports its state back.
 */

import fs from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { errorClassOf } from "../../../../src/domain/diagnostics-event.ts";
import type { FolderCheck } from "../../../../src/domain/folder-access.ts";
import type {
	HtmlPreviewCapture,
	HtmlPreviewPort,
} from "../../../../src/domain/html-render.ts";
import type { DeviceCapabilities } from "../../../../src/domain/local-capabilities.ts";
import type { LocalProvider } from "../../../../src/domain/local-route.ts";
import type { ReplyRenderer } from "../../../../src/domain/mod-reply-blocks.ts";
import type { SealingKey } from "../../../../src/domain/sealed-box.ts";
import type { ComputerLogins } from "../../../../src/domain/y-squared-local.ts";
import { holdClaudeStarts } from "../../../../src/server/jobs/claude-cli-hold.ts";
import { createInboxTurns } from "../../../../src/server/jobs/device-inbox-turns.ts";
import type {
	ReadApprovals,
	ReadLogEntry,
} from "../../../../src/server/jobs/device-live-reads.ts";
import type { MoveSummary } from "../../../../src/server/jobs/device-move-to-cloud.ts";
import {
	type DeviceRunnerState,
	startDeviceRunner,
} from "../../../../src/server/jobs/device-runner.ts";
import type { DeviceCustomize } from "../../../../src/server/jobs/device-turn-ports.ts";
import {
	parseXaiLogin,
	type XaiLocalLogin,
	XaiLoginExpired,
} from "../../../../src/server/jobs/device-xai.ts";
import type { ClaudePids } from "../../../../src/server/jobs/local-claude-background.ts";
import { claudeCliUpdated } from "../../../../src/server/jobs/local-claude-config.ts";
import {
	setFolderCheckSink,
	setLocalFailureSink,
} from "../../../../src/server/jobs/local-failure-sink.ts";
import { keepForSettling } from "../../../../src/server/jobs/local-settle.ts";
import { liveLocalTurns } from "../../../../src/server/jobs/local-turn-guard.ts";
import type { LocalProgressEvent } from "../../../../src/server/jobs/turn-box-client.ts";
import {
	type BrowserToMain,
	type BrowserToWorker,
	workerBrowserLink,
} from "../browser/link.ts";
import {
	type ComputerToMain,
	isComputerToWorker,
	workerComputerLink,
} from "../computer/link.ts";
import { codexBackendFetch, xaiBackendFetch } from "../dev-hooks.ts";
import { provideBundledCodeModeWasm } from "./code-mode-wasm.ts";
import { computerOptions } from "./computer-ops.ts";
import { folderIsPicked } from "./folder-key.ts";
import { memoryLevel } from "./memory-load.ts";
import { moveCloudChatToComputer } from "./move-to-computer.ts";
import { localAgentReply } from "./store-chats/agent-replies.ts";
import { rememberView } from "./store-chats/chat-reads.ts";
import {
	answerChatsRequest,
	parseChatsRequest,
	sidePlacement,
} from "./store-chats/chat-requests.ts";
import { storeInboxHook } from "./store-chats/inbox.ts";
import { storeLiveReadHandler } from "./store-chats/live-reads.ts";
import { createLocalHooks } from "./store-chats/local-turn-session.ts";
import { ChatSearchIndex, searchSourceOf } from "./store-chats/search-index.ts";
import { accountIdFromIdentity } from "./store-chats/setup.ts";
import { ChatStore } from "./store-chats/store.ts";
import { storeY2Wakes } from "./store-chats/y2-wakes.ts";

// run_code's QuickJS loads from the WebAssembly this bundle carries.
provideBundledCodeModeWasm();

export type RunnerWorkerData = {
	readonly edgeUrl: string;
	readonly identity: string;
	readonly keys: Partial<Record<LocalProvider, string>>;
	readonly folders: readonly string[];
	/** Folders where the user turned the default-branch push guard off. */
	readonly unguardedFolders?: readonly string[];
	/** What this computer offers the web composer (ids and folder paths, no keys). */
	readonly capabilities?: DeviceCapabilities;
	/** Why a login is missing from `capabilities` (signed out, expired): states only. */
	readonly logins?: ComputerLogins;
	readonly name: string;
	readonly platform: string;
	readonly version: string;
	readonly modelBaseUrl?: Partial<Record<LocalProvider, string>>;
	/** Development: ChatGPT's Codex backend at this loopback URL (dev-hooks.ts, devCodexBackend). */
	readonly codexBackend?: string;
	/** Development: xAI's API at this loopback URL (dev-hooks.ts, devXaiBackend). */
	readonly xaiBackend?: string;
	/** Where memory for chats on this computer lives (`<userData>/memory`). */
	readonly memoryDir?: string;
	/** The app's own folders a chat works in place (its mods folder). */
	readonly worksInPlace?: readonly string[];
	readonly pollMs?: number;
	/**
	 * The standing connection to the edge's DeviceHub (the server's push,
	 * presence, live reads). Default on; `false` leaves the HTTP heartbeat and
	 * claim poll as the only path (development).
	 */
	readonly hub?: boolean;
	/** Sealing keys for the transit queue, current first (the public half is published at connect). */
	readonly sealingKeys?: readonly SealingKey[];
	/** "Let my other devices use chats here" (default on). */
	readonly remoteReads?: boolean;
	/**
	 * The local chat store (docs/design/local-first-chats.md, phase 1, flag
	 * YTIMESY_LOCAL_FIRST): where it lives and its data key (held in memory
	 * only). Absent: the flag is off, and no store file is ever created.
	 */
	/** Development only: the runner throws when this file appears (e2e journeys). */
	readonly devCrashFile?: string;
	/** Development: memory counts as low while this file exists (dev-hooks.ts, devMemoryLoad). */
	readonly devMemoryLoadFile?: string;
	/** A shorter silence bound for a driven run (never in an installed build). */
	readonly devTurnSilentMs?: number;
	readonly localStore?: {
		readonly directory: string;
		readonly keyHex: string;
		/** One id per launch of the app. */
		readonly epoch: string;
		/** Read the server's copy back at each checkpoint and compare (development). */
		readonly verify: boolean;
		/**
		 * Local-only chats (YTIMESY_LOCAL_ONLY, docs/design/local-only-chats.md):
		 * a send from the window for a chat the server holds nothing of runs here
		 * alone. Off when absent.
		 */
		readonly localOnly?: boolean;
	};
};

export type RunnerWorkerMessage =
	| { readonly type: "state"; readonly state: DeviceRunnerState }
	/** A turn failed here; `errorClass` is the error's class name only, never its text. */
	| { readonly type: "turn-failed"; readonly errorClass?: string }
	/** A project folder did not open at the first look: codes only, for the diagnostics log. */
	| { readonly type: "folder-check"; readonly check: FolderCheck }
	/** A local store call failed and the turn went on without it: operation and error class only, for the diagnostics log. */
	| {
			readonly type: "store-write-failed";
			readonly operation: string;
			readonly errorClass: string;
	  }
	/** A damaged store was set aside at open: the main process tells the person once (store-notice.ts). */
	| {
			readonly type: "store-set-aside";
			readonly directory: string;
			readonly restored: boolean;
	  }
	/** Another device wants in: the main process decides, and asks the person here when they chose that (read-approvals.ts). */
	| {
			readonly type: "read-approval";
			readonly id: string;
			readonly viewer: { readonly id: string; readonly label: string };
	  }
	/** A chat's move to the cloud: the main process asks the person in a native dialog. */
	| {
			readonly type: "move-confirm";
			readonly id: string;
			readonly summary: MoveSummary;
	  }
	/** One read served or refused, for the log kept on this computer. */
	| { readonly type: "read-log"; readonly entry: ReadLogEntry }
	/** The answer to a page read of the local store (chat-requests.ts). */
	| {
			readonly type: "chats-reply";
			readonly id: number;
			readonly answer: unknown;
	  }
	/** The Claude Code processes of this runner: the main process ends them at quit. */
	| { readonly type: "claude-pids"; readonly pids: ClaudePids }
	/** A turn's items as they are made, for the app's own window (before the server has them). */
	| { readonly type: "turn-progress"; readonly event: LocalProgressEvent }
	/** A chat's agent called a plugin tool: the main process runs it in the plugin's own process. */
	| {
			readonly type: "plugin-call";
			readonly id: number;
			readonly name: string;
			readonly input: unknown;
			readonly cwd: string | null;
	  }
	/** The Customize chat asks the app: its self-check and the look tool run against the app's page. */
	| {
			readonly type: "customize-call";
			readonly id: number;
			readonly op: CustomizeOp;
			readonly turnId: string;
			readonly tool?: string;
			readonly screens?: readonly string[];
			readonly inspect?: unknown;
	  }
	/** A chat's html_preview asks the app to draw a page in a hidden window of its own. */
	| {
			readonly type: "html-preview-call";
			readonly id: number;
			readonly html: string;
			readonly mode: "dark" | "light";
			readonly width: number;
	  }
	/** A chat's Grok token ran out: the main process renews the sign-in, for every chat (grok-sign-in.ts). */
	| {
			readonly type: "renew-grok";
			readonly id: number;
			/** The one the chat's token came with. */
			readonly refreshToken: string;
	  }
	/** A plan's login the runner refreshed: kept in the keychain by the main process. */
	| {
			readonly type: "save-login";
			readonly provider: LocalProvider;
			readonly login: string;
	  };

/** What the main process sends: keys and folders change in place. */
export type RunnerWorkerCommand =
	| { readonly type: "wake" }
	/** A person is being asked: the viewer waits this long. */
	| {
			readonly type: "read-approval-hold";
			readonly id: string;
			readonly ms: number;
	  }
	| {
			readonly type: "read-approval-answer";
			readonly id: string;
			readonly allow: boolean;
	  }
	| {
			readonly type: "move-confirm-answer";
			readonly id: string;
			readonly allow: boolean;
	  }
	| { readonly type: "read-access"; readonly remoteReads: boolean }
	/** Claude Code's file is being replaced: nothing here starts it meanwhile. */
	| { readonly type: "claude-cli-swap"; readonly on: boolean }
	/** Claude Code was updated: to which version, when the app did it by itself. */
	| { readonly type: "claude-cli-updated"; readonly byItselfTo: string | null }
	/** The allowed full-access plugins' tools, offered to this computer's chats (plugins/). */
	| {
			readonly type: "plugin-tools";
			readonly tools: readonly PluginToolOffer[];
	  }
	/** The running mods' reply-block renderers, named to a local-only chat's agent. */
	| {
			readonly type: "reply-renderers";
			readonly renderers: readonly ReplyRenderer[];
	  }
	| {
			readonly type: "html-preview-answer";
			readonly id: number;
			readonly ok: boolean;
			readonly value?: HtmlPreviewCapture;
			readonly error?: string;
	  }
	| {
			readonly type: "renew-grok-answer";
			readonly id: number;
			/** The sign-in to go on with (xaiLoginJson). */
			readonly login?: string;
			/** xAI refused it: the person signs in again. */
			readonly expired?: boolean;
			readonly error?: string;
	  }
	| {
			readonly type: "customize-answer";
			readonly id: number;
			readonly ok: boolean;
			readonly value?: unknown;
			readonly error?: string;
	  }
	| {
			readonly type: "plugin-call-answer";
			readonly id: number;
			readonly ok: boolean;
			readonly value?: string;
			readonly error?: string;
	  }
	/** A page read of the local store, forwarded by the main process (chats-bridge.ts). */
	| {
			readonly type: "chats-request";
			readonly id: number;
			readonly request: unknown;
	  }
	| { readonly type: "stop" }
	| {
			readonly type: "update";
			/** This same computer's identity, renewed. */
			readonly identity?: string;
			readonly keys: Partial<Record<LocalProvider, string>>;
			readonly folders: readonly string[];
			readonly unguardedFolders?: readonly string[];
			readonly capabilities?: DeviceCapabilities;
			readonly logins?: ComputerLogins;
	  };

const data = workerData as RunnerWorkerData;

// A driven run ends the runner as a crash does, by writing this file (never set in an installed build).
const crashFile = data.devCrashFile;
if (crashFile)
	setInterval(() => {
		if (!fs.existsSync(crashFile)) return;
		fs.rmSync(crashFile, { force: true });
		throw new Error("Development: the runner was told to crash.");
	}, 300).unref();
let keys = data.keys;
let offer = data.capabilities;
let loginStates = data.logins ?? {};
let folders = new Set(data.folders.map((folder) => path.resolve(folder)));
let unguarded = new Set(
	(data.unguardedFolders ?? []).map((folder) => path.resolve(folder)),
);
let failures = 0;
// A turn that ends in an error here is recorded in the app's local
// diagnostics log by class (RangeError, say), so the cause is known on this
// computer even when the chat only shows a short line.
let reportedFailures = 0;
setLocalFailureSink((error) => {
	reportedFailures++;
	if (reportedFailures > 50) return;
	parentPort?.postMessage({
		type: "turn-failed",
		errorClass: errorClassOf(error),
	} satisfies RunnerWorkerMessage);
});
let reportedFolderChecks = 0;
setFolderCheckSink((check) => {
	reportedFolderChecks++;
	if (reportedFolderChecks > 50) return;
	parentPort?.postMessage({
		type: "folder-check",
		check,
	} satisfies RunnerWorkerMessage);
});
let remoteReads = data.remoteReads !== false;

/** A tool of an allowed full-access plugin, as the main process offers it. */
export type PluginToolOffer = {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: Record<string, unknown>;
	/** The app's own tool (app_customize), not a plugin's: offered under its own description. */
	readonly builtIn?: boolean;
};
let pluginTools: readonly PluginToolOffer[] = [];
let replyRenderers: readonly ReplyRenderer[] = [];
let nextPluginCall = 1;
const pluginCalls = new Map<
	number,
	{ resolve: (value: string) => void; reject: (error: Error) => void }
>();
/** Plugin tools for a turn: each call goes to the main process, which runs it in the plugin's process. */
const extraTools = async () =>
	pluginTools.map((offer) => ({
		...offer,
		call: (input: unknown, context: { readonly cwd: string | null }) =>
			new Promise<string>((resolve, reject) => {
				const id = nextPluginCall++;
				pluginCalls.set(id, { resolve, reject });
				parentPort?.postMessage({
					type: "plugin-call",
					id,
					name: offer.name,
					input,
					cwd: context.cwd,
				} satisfies RunnerWorkerMessage);
			}),
	}));

/** html_preview: the app draws the page; the answer is its height, picture and console errors. */
let nextPreviewCall = 1;
const previewCalls = new Map<
	number,
	{
		resolve: (value: HtmlPreviewCapture) => void;
		reject: (error: Error) => void;
	}
>();
const htmlPreview: HtmlPreviewPort = (input) =>
	new Promise<HtmlPreviewCapture>((resolve, reject) => {
		const id = nextPreviewCall++;
		previewCalls.set(id, { resolve, reject });
		parentPort?.postMessage({
			type: "html-preview-call",
			id,
			html: input.html,
			mode: input.mode,
			width: input.width,
		} satisfies RunnerWorkerMessage);
	});

let nextGrokRenewal = 1;
const grokRenewals = new Map<
	number,
	{ resolve: (login: XaiLocalLogin) => void; reject: (error: Error) => void }
>();
const renewGrok = (refreshToken: string) =>
	new Promise<XaiLocalLogin>((resolve, reject) => {
		const id = nextGrokRenewal++;
		grokRenewals.set(id, { resolve, reject });
		parentPort?.postMessage({
			type: "renew-grok",
			id,
			refreshToken,
		} satisfies RunnerWorkerMessage);
	});

/** What the Customize chat asks the app (packages/desktop/src/mods/self-check-guard.ts). */
export type CustomizeOp =
	| "start"
	| "afterTool"
	| "beforeFinish"
	| "look"
	| "inspect";
let nextCustomizeCall = 1;
const customizeCalls = new Map<
	number,
	{ resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
const askApp = (
	op: CustomizeOp,
	turnId: string,
	extra: {
		tool?: string;
		screens?: readonly string[];
		inspect?: unknown;
	} = {},
) =>
	new Promise<unknown>((resolve, reject) => {
		const id = nextCustomizeCall++;
		customizeCalls.set(id, { resolve, reject });
		parentPort?.postMessage({
			type: "customize-call",
			id,
			op,
			turnId,
			...extra,
		} satisfies RunnerWorkerMessage);
	});
const noteOrNull = (value: unknown) =>
	typeof value === "string" && value ? value : null;
/** The Customize chat: a local chat in the app's own mods folder (worksInPlace). */
const customize: DeviceCustomize = {
	owns: (folder) =>
		(data.worksInPlace ?? []).some(
			(owned) => path.resolve(owned) === path.resolve(folder),
		),
	start: async (turnId) => {
		await askApp("start", turnId);
	},
	afterTool: async (turnId, tool) =>
		noteOrNull(await askApp("afterTool", turnId, { tool })),
	beforeFinish: async (turnId) =>
		noteOrNull(await askApp("beforeFinish", turnId)),
	inspect: async (request) =>
		String((await askApp("inspect", "", { inspect: request })) ?? ""),
	look: async (screens) => {
		const value = (await askApp("look", "", { screens })) as {
			text?: unknown;
			images?: unknown;
		} | null;
		return {
			text: typeof value?.text === "string" ? value.text : "",
			images: Array.isArray(value?.images)
				? (value.images as { label: string; base64: string }[])
				: [],
		};
	},
};

/** The built-in browser lives in the main process; the agent's browser tools reach it by messages. */
const browser = workerBrowserLink({
	post: (message: BrowserToMain) => parentPort?.postMessage(message),
	onAnswer: (listener) =>
		parentPort?.on("message", (message: unknown) => {
			if ((message as BrowserToWorker | null)?.type === "browser-answer")
				listener(message as BrowserToWorker);
		}),
});

/** Opt-in computer use lives in the main process too (computer/service.ts); the agent's computer tools reach it by messages. */
const computer = workerComputerLink({
	post: (message: ComputerToMain) => parentPort?.postMessage(message),
	onAnswer: (listener) =>
		parentPort?.on("message", (message: unknown) => {
			if (isComputerToWorker(message)) listener(message);
		}),
});

/**
 * The local store, beside the server (phase 1). A store that will not open
 * never stops chats: they run as they do without it.
 */
/** Long after the first chat is readable: a backup scans and copies the whole database. */
const FIRST_BACKUP_DELAY_MS = 60_000;

/** Turns the last runner left running: their Super agents are told once this one can send. */
let cutOff: readonly { chatId: string; turnId: string }[] = [];

function openLocalStore() {
	const config = data.localStore;
	if (!config) return null;
	try {
		const store = ChatStore.open(
			config.directory,
			Buffer.from(config.keyHex, "hex"),
		);
		const { settled, ...recovered } = store.recoverOrphans(config.epoch);
		cutOff = settled;
		// The server still holds each as running: it is settled there once the
		// runner is up (local-settle.ts), however long the server takes to answer.
		// A turn of a local-only chat has nothing on the server to settle: the
		// store's own `interrupted` state and its notice are all there is.
		for (const turn of settled)
			if (!store.chatInfo(turn.chatId)?.meta?.localOnly)
				keepForSettling(store, turn, { contentFree: true });
		if (recovered.turns)
			console.log(
				JSON.stringify({ ytimesy: "local-store-recovered", ...recovered }),
			);
		if (store.info.setAside)
			console.warn(
				JSON.stringify({
					ytimesy: "local-store-warning",
					op: "open",
					error: "damaged-set-aside",
					restored: Boolean(store.info.restoredFrom),
				}),
			);
		if (store.info.setAside)
			parentPort?.postMessage({
				type: "store-set-aside",
				directory: config.directory,
				restored: Boolean(store.info.restoredFrom),
			} satisfies RunnerWorkerMessage);
		// The first backup of the day a little after start (never on the way to
		// the first chat), then one a day while the app runs.
		setTimeout(() => {
			try {
				store.backup();
			} catch {
				// The next try.
			}
		}, FIRST_BACKUP_DELAY_MS).unref();
		setInterval(
			() => {
				try {
					store.backup();
				} catch {
					// The next day's try.
				}
			},
			6 * 60 * 60_000,
		).unref();
		return {
			store,
			hooks: createLocalHooks({
				store,
				epoch: config.epoch,
				verify: config.verify,
				// The store is only open with YTIMESY_LOCAL_FIRST: chats' content stays here.
				contentFree: true,
				...(config.localOnly ? { localOnly: true } : {}),
				// What this computer can run now: the local Super agent's models.
				computer: () => ({
					capabilities: offer ?? null,
					logins: loginStates,
				}),
				onWriteFailure: (operation, errorClass) =>
					parentPort?.postMessage({
						type: "store-write-failed",
						operation,
						errorClass,
					} satisfies RunnerWorkerMessage),
				...(accountIdFromIdentity(data.identity)
					? { userId: accountIdFromIdentity(data.identity) as string }
					: {}),
			}),
		};
	} catch (error) {
		console.warn(
			JSON.stringify({
				ytimesy: "local-store-warning",
				op: "open",
				error: error instanceof Error ? error.name : "unknown",
			}),
		);
		return null;
	}
}
const local = openLocalStore();

/** The sidebar's text index (search-index.ts): in memory, built in steps, never at store open. */
const SEARCH_INDEX_START_MS = 4000;
const SEARCH_INDEX_STEP_MS = 40;
let searchIndex: ChatSearchIndex | null = null;
let searchPumpTimer: ReturnType<typeof setTimeout> | null = null;
function kickSearchIndex(delayMs: number) {
	if (!local) return;
	// A search starts the work now, even when a delayed start is waiting.
	if (searchPumpTimer && delayMs > 0) return;
	if (searchPumpTimer) clearTimeout(searchPumpTimer);
	const run = () => {
		searchPumpTimer = null;
		try {
			searchIndex ??= new ChatSearchIndex(searchSourceOf(local.store));
			if (searchIndex.step(3))
				searchPumpTimer = setTimeout(run, SEARCH_INDEX_STEP_MS);
		} catch {
			searchIndex = null;
		}
	};
	searchPumpTimer = setTimeout(run, delayMs);
}

/** Who is let in is decided in the main process (it may show a native dialog); a thread cannot. */
const approvalWaiting = new Map<string, (allow: boolean) => void>();
const approvalHolds = new Map<string, (ms: number) => void>();
const approvals: ReadApprovals = {
	decide: (viewer, hold) =>
		new Promise((resolve) => {
			const id = crypto.randomUUID();
			// The viewer waits only while a person decides; no answer is a no.
			approvalHolds.set(id, hold);
			const settle = (allow: boolean) => {
				clearTimeout(timer);
				approvalWaiting.delete(id);
				approvalHolds.delete(id);
				resolve(allow ? "allow" : "deny");
			};
			const timer = setTimeout(() => settle(false), 65_000);
			approvalWaiting.set(id, settle);
			parentPort?.postMessage({
				type: "read-approval",
				id,
				viewer,
			} satisfies RunnerWorkerMessage);
		}),
	log: (entry) =>
		parentPort?.postMessage({
			type: "read-log",
			entry,
		} satisfies RunnerWorkerMessage),
};
/** Moves to the cloud are confirmed in the main process (a native dialog); no answer is a no. */
const moveWaiting = new Map<string, (allow: boolean) => void>();
const confirmMove = (summary: MoveSummary) =>
	new Promise<boolean>((resolve) => {
		const id = crypto.randomUUID();
		const timer = setTimeout(() => {
			moveWaiting.delete(id);
			resolve(false);
		}, 10 * 60_000);
		moveWaiting.set(id, (allow) => {
			clearTimeout(timer);
			moveWaiting.delete(id);
			resolve(allow);
		});
		parentPort?.postMessage({
			type: "move-confirm",
			id,
			summary,
		} satisfies RunnerWorkerMessage);
	});
/** The event with the store's revision for its chat (only when the store holds the chat). */
function localRevision<Event extends { readonly sessionId: string }>(
	event: Event,
): Event | (Event & { readonly rev: number }) {
	try {
		const info = local?.store.chatInfo(event.sessionId);
		return info ? { ...event, rev: info.itemsRev } : event;
	} catch {
		return event;
	}
}

/** Wakes a project's Super agent here when one of its threads settles (set once the runner exists). */
let y2Wakes: ReturnType<typeof storeY2Wakes> | null = null;
/** Starts what the sealed inbox holds (set once the runner exists; the hook below runs after it). */
let drainInbox: () => void = () => undefined;
/** The runner's own send and stop, for the web's computer ops (set once the runner exists). */
let runnerRef: Pick<
	ReturnType<typeof startDeviceRunner>,
	"startLocal" | "stopLocal" | "changeQueued"
> | null = null;

/** Development: the plans' backends the end-to-end harness stands in for. */
function devFetch() {
	const codex = data.codexBackend
		? codexBackendFetch(data.codexBackend)
		: fetch;
	return data.xaiBackend ? xaiBackendFetch(data.xaiBackend, codex) : codex;
}

const runner = startDeviceRunner({
	...(local ? { local: local.hooks } : {}),
	// A local turn always ends in the store: see src/server/jobs/local-turn-guard.ts.
	turnGuard: {
		...(data.devTurnSilentMs
			? {
					silentMs: data.devTurnSilentMs,
					checkMs: Math.max(200, Math.floor(data.devTurnSilentMs / 4)),
					stopGraceMs: data.devTurnSilentMs,
				}
			: {}),
		onUnsettled: (info) =>
			console.warn(
				JSON.stringify({ ytimesy: "local-turn-unsettled", ...info }),
			),
	},
	edgeUrl: data.edgeUrl,
	identity: data.identity,
	logins: {
		apiKey: async (provider) => keys[provider] ?? null,
		grokPlan: () => parseXaiLogin(keys.xai ?? "") !== null,
		renewXai: renewGrok,
		saveLogin: async (provider, login) => {
			keys = { ...keys, [provider]: login };
			parentPort?.postMessage({
				type: "save-login",
				provider,
				login,
			} satisfies RunnerWorkerMessage);
		},
	},
	browser,
	computer,
	confirmMove,
	allowed: (folder) => folderIsPicked(folders, folder),
	// The server holds an opaque id for a folder (local-first phase 3), made here.
	resolveFolder: (folder) =>
		local
			? ([...folders].find(
					(picked) => local.store.folderId(picked) === folder,
				) ?? null)
			: null,
	allowDefaultPush: (folder) => unguarded.has(path.resolve(folder)),
	extraTools,
	replyRenderers: () => replyRenderers,
	...(data.worksInPlace?.length ? { customize } : {}),
	htmlPreview,
	worksInPlace: (folder) =>
		(data.worksInPlace ?? []).some(
			(owned) => path.resolve(owned) === path.resolve(folder),
		),
	capabilities: () => offer ?? { providers: [], folders: [] },
	name: data.name,
	platform: data.platform,
	version: data.version,
	...(data.modelBaseUrl
		? {
				modelBaseUrl: {
					...data.modelBaseUrl,
					// Grok keeps its own address, so its requests are the real ones.
					...(data.xaiBackend ? { xai: undefined } : {}),
				} as Partial<Record<LocalProvider, string>>,
			}
		: {}),
	...(data.codexBackend || data.xaiBackend ? { fetch: devFetch() } : {}),
	...(data.memoryDir
		? {
				memoryDir: data.memoryDir,
				// Beside it, in this app's own folder: another copy of the app has its own.
				claudeBackgroundFile: path.join(
					path.dirname(data.memoryDir),
					"claude-background.json",
				),
			}
		: {}),
	lowMemory: async () =>
		data.devMemoryLoadFile
			? fs.existsSync(data.devMemoryLoadFile)
			: (await memoryLevel()) !== null,
	onClaudePids: (pids) =>
		parentPort?.postMessage({
			type: "claude-pids",
			pids,
		} satisfies RunnerWorkerMessage),
	...(data.pollMs ? { pollMs: data.pollMs } : {}),
	...(data.hub === false
		? {}
		: {
				hub: {
					// Live reads need the local store; without it the computer answers none.
					...(local
						? {
								reads: {
									handler: storeLiveReadHandler(local.store, {
										titleOf: (chatId) =>
											local.store.chatInfo(chatId)?.title ?? null,
										// The web lists, writes to and stops this computer's chats live
										// (local-only users only: the hub refuses the ops for anyone else).
										...(data.localStore?.localOnly
											? {
													computer: computerOptions({
														folders: () => [...folders],
														folderId: (folder) => local.store.folderId(folder),
														projectIdOf: (folder) =>
															local.store.addLocalProject(folder).id,
														holds: (chatId, messageId) =>
															local.store.positionOfItem(chatId, messageId) !==
																null ||
															local.store
																.queueList(chatId)
																.some(
																	(queued) => queued.messageId === messageId,
																),
														startLocal: (request) =>
															runnerRef?.startLocal
																? runnerRef.startLocal(request)
																: Promise.resolve({
																		started: false as const,
																		reason: "off" as const,
																	}),
														stopLocal: (chatId) =>
															runnerRef?.stopLocal(chatId) === true,
														changeQueued: (change) =>
															runnerRef?.changeQueued(change) === true,
														y2Project: (chatId) => {
															const project =
																local.store.localY2Project(chatId);
															return project
																? {
																		projectId: project.id,
																		folder: project.folder,
																	}
																: null;
														},
														exists: (chatId) =>
															local.store.chatInfo(chatId) !== null,
														// As the window's own send keeps its model with the chat.
														noteModel: (chatId, modelId) =>
															void rememberView(local.store, {
																chatId,
																fields: {
																	listedModelId: modelId,
																	listedModelAt: Date.now(),
																},
															}),
													}),
												}
											: {}),
									}),
									remoteReads: () => remoteReads,
									approvals,
								},
							}
						: {}),
					publicKey: () => data.sealingKeys?.[0]?.publicKey,
					// A sealed message from another device is stored here, then acknowledged;
					// without the store (or a key) it is left on the server, where it expires.
					...(local && data.sealingKeys?.length
						? {
								inbox: storeInboxHook(
									local.store,
									() => data.sealingKeys ?? [],
									() => drainInbox(),
								),
							}
						: {}),
				},
			}),
	onLocalProgress: (event) => {
		parentPort?.postMessage({
			type: "turn-progress",
			// The store committed these items before this event (local-turn-session.ts):
			// `rev` is the chat's revision then, so the page can order it against its reads.
			event: localRevision(event),
		} satisfies RunnerWorkerMessage);
		// A thread of a project here started or settled: its Super agent here is woken (y2-wakes.ts).
		if (!event.refused && !event.suggestion) {
			if (!event.settled)
				y2Wakes?.started({ chatId: event.sessionId, turnId: event.turnId });
			else
				y2Wakes?.settled({
					chatId: event.sessionId,
					turnId: event.turnId,
					settled: event.settled,
				});
		}
		if (event.settled) replyToAsker(event.sessionId);
	},
	onState: (state) =>
		parentPort?.postMessage({
			type: "state",
			state,
		} satisfies RunnerWorkerMessage),
});

runnerRef = runner;

// The computer's Super agent of each project here is woken when one of the
// project's threads settles (local-only chats: the server's crew never hears of them).
if (local && runner.startLocal && data.localStore?.localOnly) {
	const startLocal = runner.startLocal;
	y2Wakes = storeY2Wakes({
		store: local.store,
		submit: (request) => startLocal(request),
	});
	for (const turn of cutOff) y2Wakes.settled({ ...turn, settled: "failed" });
}

/**
 * The sidebar follows the store: a turn of this launch the store holds as
 * running that no run holds any more (it ended without settling) is settled
 * as interrupted, its Super agent is told and the server's side is settled.
 * The guard around each turn (local-turn-guard.ts) settles them as they end;
 * this is the safety net behind it, for what no guard saw.
 */
const ABANDONED_TURN_AFTER_MS = 2 * 60_000;
if (local && data.localStore) {
	const sweepStore = local.store;
	const sweepEpoch = data.localStore.epoch;
	setInterval(() => {
		try {
			const { settled, ...swept } = sweepStore.recoverOrphans(sweepEpoch, {
				live: liveLocalTurns,
				olderThanMs: ABANDONED_TURN_AFTER_MS,
			});
			if (!settled.length) return;
			console.log(JSON.stringify({ ytimesy: "local-turn-swept", ...swept }));
			for (const turn of settled) {
				if (!sweepStore.chatInfo(turn.chatId)?.meta?.localOnly)
					keepForSettling(sweepStore, turn, { contentFree: true });
				y2Wakes?.settled({ ...turn, settled: "failed" });
				parentPort?.postMessage({
					type: "turn-progress",
					event: {
						sessionId: turn.chatId,
						turnId: turn.turnId,
						items: [],
						settled: "failed",
					},
				} satisfies RunnerWorkerMessage);
			}
		} catch {
			// The next pass.
		}
	}, 30_000).unref();
}

/**
 * A turn that another Super agent's or thread's request started has ended: its final
 * reply goes back into the asker's chat, which wakes it (agent-replies.ts).
 * Once per reply, however many settled events the turn sends.
 */
const repliesSent = new Set<string>();
function replyToAsker(chatId: string) {
	if (!local || !runner.startLocal) return;
	let reply: ReturnType<typeof localAgentReply> = null;
	try {
		reply = localAgentReply(local.store, chatId);
	} catch {
		return;
	}
	if (!reply) return;
	const key = `${reply.chatId}\u0000${reply.text}`;
	if (repliesSent.has(key)) return;
	repliesSent.add(key);
	void runner
		.startLocal({
			chatId: reply.chatId,
			text: reply.text,
			sentBy: "super-agent",
			modelId: reply.modelId,
			clientTurnId: crypto.randomUUID(),
		})
		.catch(() => repliesSent.delete(key));
}

// A message another of the person's devices sent (stored in the inbox, sealed
// under the store's key) becomes a started turn through the same queue and
// local start as a send from this app's window (device-inbox-turns.ts).
if (local && runner.startLocal) {
	const startLocal = runner.startLocal;
	const inboxTurns = createInboxTurns({
		list: () => local.store.inboxMessages(),
		remove: (messageId) => local.store.removeInboxMessage(messageId),
		holds: (chatId, messageId) =>
			local.store.positionOfItem(chatId, messageId) !== null ||
			local.store
				.queueList(chatId)
				.some((queued) => queued.messageId === messageId),
		submit: (request) => startLocal(request),
		refused: ({ chatId, reason }) => {
			console.log(JSON.stringify({ ytimesy: "local-inbox-refused", reason }));
			parentPort?.postMessage({
				type: "turn-progress",
				event: {
					sessionId: chatId,
					turnId: crypto.randomUUID(),
					items: [],
					settled: "failed",
					refused: {
						code: "refused",
						message: "A message from another device could not start here.",
					},
				},
			} satisfies RunnerWorkerMessage);
		},
	});
	drainInbox = () => void inboxTurns.drain().catch(() => undefined);
	// A restart's leftovers start now; the interval is the safety net behind the store hook.
	drainInbox();
	setInterval(() => drainInbox(), 2_000).unref();
}

parentPort?.on("message", (message: RunnerWorkerCommand) => {
	if (message?.type === "wake") runner.wake();
	if (message?.type === "read-approval-hold")
		approvalHolds.get(message.id)?.(message.ms);
	if (message?.type === "read-approval-answer")
		approvalWaiting.get(message.id)?.(message.allow);
	if (message?.type === "move-confirm-answer")
		moveWaiting.get(message.id)?.(message.allow === true);
	if (message?.type === "read-access") remoteReads = message.remoteReads;
	if (message?.type === "claude-cli-swap") holdClaudeStarts(message.on);
	if (message?.type === "claude-cli-updated") {
		claudeCliUpdated(message.byItselfTo);
		runner.claudeUpdated();
	}
	if (message?.type === "plugin-tools") pluginTools = message.tools;
	if (message?.type === "reply-renderers") replyRenderers = message.renderers;
	if (message?.type === "html-preview-answer") {
		const waiting = previewCalls.get(message.id);
		previewCalls.delete(message.id);
		if (message.ok && message.value) waiting?.resolve(message.value);
		else
			waiting?.reject(
				new Error(message.error ?? "The app could not draw the page."),
			);
	}
	if (message?.type === "renew-grok-answer") {
		const waiting = grokRenewals.get(message.id);
		grokRenewals.delete(message.id);
		const login = message.login ? parseXaiLogin(message.login) : null;
		if (login && message.login) {
			keys = { ...keys, xai: message.login };
			waiting?.resolve(login);
		} else
			waiting?.reject(
				message.expired
					? new XaiLoginExpired()
					: new Error(
							message.error ?? "The Grok sign-in could not be renewed.",
						),
			);
	}
	if (message?.type === "customize-answer") {
		const waiting = customizeCalls.get(message.id);
		customizeCalls.delete(message.id);
		if (message.ok) waiting?.resolve(message.value ?? null);
		else waiting?.reject(new Error(message.error ?? "The app did not answer."));
	}
	if (message?.type === "plugin-call-answer") {
		const waiting = pluginCalls.get(message.id);
		pluginCalls.delete(message.id);
		if (message.ok) waiting?.resolve(message.value ?? "");
		else
			waiting?.reject(new Error(message.error ?? "The plugin did not answer."));
	}
	if (message?.type === "chats-request") {
		const request = parseChatsRequest(message.request);
		// A send starts the turn here at once; the answer is only "started".
		if (request?.op === "send") {
			const reply = (answer: unknown) =>
				parentPort?.postMessage({
					type: "chats-reply",
					id: message.id,
					answer,
				} satisfies RunnerWorkerMessage);
			if (!runner.startLocal) return reply({ started: false, reason: "off" });
			// A side chat works where its Main does: the computer says where, not the page.
			const beside =
				request.sideOf && local?.store
					? sidePlacement(local.store, request.sideOf)
					: null;
			if (request.sideOf && !beside)
				return reply({ started: false, reason: "no-local-copy" });
			const newChat = beside ?? request.newChat;
			// A chat that continues a coding agent's session: its history goes into
			// this computer's store first (never to the server), as the chat's first
			// finished turn. A chat that already has history is never overwritten.
			const importTurnId = request.imported ? crypto.randomUUID() : null;
			if (request.imported && importTurnId) {
				try {
					if (!local?.store) return reply({ started: false, reason: "off" });
					local.store.importHistory({
						chatId: request.chatId,
						turnId: importTurnId,
						items: request.imported.items,
						messages: request.imported.messages,
						title: request.imported.title,
						source: request.imported.source,
						folder: request.imported.folder,
					});
				} catch {
					return reply({ started: false, reason: "off" });
				}
			}
			const undoImport = () => {
				if (!importTurnId) return;
				try {
					local?.store.discardTurn(request.chatId, importTurnId);
				} catch {
					// The copy stays; it is never shown without a chat on the server.
				}
			};
			void runner
				.startLocal({
					chatId: request.chatId,
					text: request.text,
					// The app window's composer: the only sender of a "send" request.
					sentBy: "person",
					modelId: request.modelId,
					...(request.variant ? { variant: request.variant } : {}),
					...(request.speed ? { speed: request.speed } : {}),
					...(request.suggest === true ? { suggest: true as const } : {}),
					clientTurnId: request.clientTurnId,
					...(request.messageId ? { messageId: request.messageId } : {}),
					...(newChat ? { newChat } : {}),
					...(request.attachments ? { attachments: request.attachments } : {}),
				})
				.then(
					(answer) => {
						if (importTurnId && !(answer as { started?: boolean })?.started)
							undoImport();
						reply(answer);
					},
					() => {
						undoImport();
						reply({ started: false, reason: "off" });
					},
				);
			return;
		}
		// Move to computer (local-only mode): the cloud chat is read with this
		// computer's identity, written to the store, and only then deleted in the cloud.
		if (request?.op === "move-to-computer") {
			const reply = (answer: unknown) =>
				parentPort?.postMessage({
					type: "chats-reply",
					id: message.id,
					answer,
				} satisfies RunnerWorkerMessage);
			const folder = path.resolve(request.folder);
			if (!local || !folderIsPicked(folders, folder))
				return reply({
					ok: false,
					message: "This computer did not pick that folder.",
				});
			void moveCloudChatToComputer({
				client: { move: (step) => runner.moveStep(step) },
				store: local.store,
				chatId: request.chatId,
				folder,
			}).then(reply, () =>
				reply({
					ok: false,
					message: "The move did not work. Nothing was changed.",
				}),
			);
			return;
		}
		// Send now and Edit on a waiting message: the runner holds the turn it may go to.
		if (request?.op === "queued" && request.change)
			runner.changeQueued({ chatId: request.chatId, ...request.change });
		// Stop for a turn that runs here alone: the runner holds it, the server does not.
		if (request?.op === "stop") {
			parentPort?.postMessage({
				type: "chats-reply",
				id: message.id,
				answer: runner.stopLocal(request.chatId),
			} satisfies RunnerWorkerMessage);
			return;
		}
		// The person types in the chat, or put it away: the runner holds its Claude Code.
		if (request?.op === "ready") {
			void runner
				.readyClaude(
					request.chatId,
					request.modelId && !request.end
						? {
								modelId: request.modelId,
								...(request.variant ? { variant: request.variant } : {}),
								...(request.newIn ? { newIn: request.newIn } : {}),
							}
						: null,
				)
				.then((answer) =>
					parentPort?.postMessage({
						type: "chats-reply",
						id: message.id,
						answer,
					} satisfies RunnerWorkerMessage),
				);
			return;
		}
		if (request?.op === "hide" && request.hidden)
			void runner.readyClaude(request.chatId, null);
		// What a chat waits for: the runner keeps the wakes and stops a command.
		if (request?.op === "wakes") {
			const reply = (answer: unknown) =>
				parentPort?.postMessage({
					type: "chats-reply",
					id: message.id,
					answer,
				} satisfies RunnerWorkerMessage);
			void runner
				.wakes(request.chatId, request.cancel)
				.then(reply, () => reply([]));
			return;
		}
		// The text index starts a few seconds after the page first asks for the
		// chat list (never at store open), and again when a search finds chats
		// changed since: a few chats per step, between the runner's own work.
		if (request?.op === "list" || request?.op === "search")
			kickSearchIndex(request.op === "search" ? 0 : SEARCH_INDEX_START_MS);
		const answer = request
			? answerChatsRequest(
					local?.store ?? null,
					request,
					[...folders],
					searchIndex,
				)
			: null;
		parentPort?.postMessage({
			type: "chats-reply",
			id: message.id,
			answer,
		} satisfies RunnerWorkerMessage);
	}
	if (message?.type === "update") {
		if (message.identity) runner.renewIdentity(message.identity);
		keys = message.keys;
		offer = message.capabilities ?? offer;
		loginStates = message.logins ?? loginStates;
		folders = new Set(message.folders.map((folder) => path.resolve(folder)));
		unguarded = new Set(
			(message.unguardedFolders ?? []).map((folder) => path.resolve(folder)),
		);
		runner.wake();
		// The web list shows the change now, not at the next heartbeat.
		runner.refresh();
	}
	// Running turns finish first; nothing new is claimed meanwhile.
	if (message?.type === "stop")
		void runner.stop().then(() => {
			try {
				local?.store.close();
			} catch {
				// Closing is a courtesy; the process ends next.
			}
			process.exit(0);
		});
});

process.on("unhandledRejection", () => {
	failures++;
	if (failures <= 20)
		parentPort?.postMessage({
			type: "turn-failed",
		} satisfies RunnerWorkerMessage);
});
