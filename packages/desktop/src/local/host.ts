/**
 * Local chats in the main process (docs/local-execution.md): the store
 * (keychain-encrypted identity and keys, picked folders), the runner worker
 * (restarted whenever they change), and the bridge's `local` calls. Every
 * call must come from an app page; the page never gets a key or the identity
 * back, only LocalChatsState.
 */
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import {
	BrowserWindow,
	dialog,
	type IpcMainInvokeEvent,
	ipcMain,
	safeStorage,
} from "electron";
import type { DesktopEventName } from "../../../../src/domain/analytics.ts";
import type {
	DevicePairing,
	LocalChatsState,
} from "../../../../src/domain/desktop-bridge.ts";
import {
	isLocalProvider,
	LOCAL_PROVIDERS,
	type LocalProvider,
} from "../../../../src/domain/local-route.ts";
import {
	pushApprovedLocally,
	pushChatBranch,
} from "../../../../src/server/jobs/device-workspace.ts";
import { CHANNELS } from "../channels.ts";
import type {
	RunnerWorkerCommand,
	RunnerWorkerData,
	RunnerWorkerMessage,
} from "./runner-worker.ts";

/**
 * How long a replaced runner may keep finishing its turns (it exits by itself
 * once they end); a turn still running then is taken back by the edge when
 * its lease lapses, and runs again.
 */
const REPLACED_RUNNER_GRACE_MS = 30 * 60_000;

import { type Cipher, LocalChatsStore } from "./store.ts";

/** The OS keychain (Keychain, DPAPI, libsecret); plain base64 only where none exists. */
function keychainCipher(): Cipher {
	return {
		encrypt: (plain) =>
			safeStorage.isEncryptionAvailable()
				? `k:${safeStorage.encryptString(plain).toString("base64")}`
				: `p:${Buffer.from(plain, "utf8").toString("base64")}`,
		decrypt: (sealed) =>
			sealed.startsWith("k:")
				? safeStorage.decryptString(Buffer.from(sealed.slice(2), "base64"))
				: Buffer.from(sealed.slice(2), "base64").toString("utf8"),
	};
}

/** A provider's model at another base URL (a local proxy; the end-to-end harness). */
function modelBaseUrl(env: NodeJS.ProcessEnv) {
	const value = env.YTIMESY_LOCAL_MODEL_BASE_URL?.trim();
	if (!value) return undefined;
	const url = new URL(value);
	return Object.fromEntries(
		LOCAL_PROVIDERS.map((provider) => [provider, url.toString()]),
	) as Partial<Record<LocalProvider, string>>;
}

export function startLocalChats(input: {
	readonly userData: string;
	readonly appOrigin: string;
	readonly appVersion: string;
	readonly fromApp: (event: IpcMainInvokeEvent) => void;
	readonly isAppUrl: (url: string) => boolean;
	readonly report: (name: DesktopEventName) => void;
	readonly env?: NodeJS.ProcessEnv;
}) {
	const env = input.env ?? process.env;
	const store = new LocalChatsStore(input.userData, keychainCipher());
	let worker: Worker | null = null;
	let runner: {
		status: LocalChatsState["runner"];
		running: number;
		message?: string;
	} = { status: "off", running: 0 };

	const state = () => store.state(runner);
	const broadcast = () => {
		const current = state();
		for (const window of BrowserWindow.getAllWindows()) {
			const contents = window.webContents;
			if (!contents.isDestroyed() && input.isAppUrl(contents.getURL()))
				contents.send(CHANNELS.localState, current);
		}
	};

	const stopRunner = () => {
		const old = worker;
		worker = null;
		if (!old) return;
		old.postMessage({ type: "stop" } satisfies RunnerWorkerCommand);
		setTimeout(() => void old.terminate(), REPLACED_RUNNER_GRACE_MS).unref();
	};

	/** Keys and folders reach the running runner in place: no turn is cut off. */
	const updateRunner = () => {
		if (!worker) return startRunner();
		worker.postMessage({
			type: "update",
			keys: store.keys(),
			folders: store.folders(),
		} satisfies RunnerWorkerCommand);
		broadcast();
	};

	const startRunner = () => {
		stopRunner();
		const device = store.device();
		if (!device) {
			runner = { status: "off", running: 0 };
			broadcast();
			return;
		}
		const data: RunnerWorkerData = {
			edgeUrl: device.edgeUrl,
			identity: device.identity,
			keys: store.keys(),
			folders: store.folders(),
			name: os.hostname().slice(0, 120) || "Computer",
			platform: process.platform,
			version: input.appVersion,
			...(modelBaseUrl(env) ? { modelBaseUrl: modelBaseUrl(env) } : {}),
			...(env.YTIMESY_LOCAL_POLL_MS
				? { pollMs: Number(env.YTIMESY_LOCAL_POLL_MS) }
				: {}),
		};
		const started = new Worker(path.join(__dirname, "local-runner.cjs"), {
			workerData: data,
		});
		worker = started;
		started.on("message", (message: RunnerWorkerMessage) => {
			if (worker !== started) return;
			if (message.type === "turn-failed") {
				input.report("local_turn_failed");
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
		});
		started.on("error", () => {
			if (worker !== started) return;
			input.report("local_turn_failed");
			runner = {
				status: "off",
				running: 0,
				message:
					"The local runner stopped. It restarts when you reopen the app.",
			};
			broadcast();
		});
	};

	const handle = <T>(
		channel: string,
		run: (event: IpcMainInvokeEvent, value: unknown) => Promise<T> | T,
	) =>
		ipcMain.handle(channel, async (event, value: unknown) => {
			input.fromApp(event);
			return run(event, value);
		});

	handle(CHANNELS.localStatus, () => state());
	handle(CHANNELS.localPair, (_event, value) => {
		store.pair(value as DevicePairing);
		startRunner();
		return state();
	});
	handle(CHANNELS.localUnpair, () => {
		store.unpair();
		startRunner();
		return state();
	});
	handle(CHANNELS.localSetKey, (_event, value) => {
		const { provider, key } = (value ?? {}) as {
			provider?: unknown;
			key?: unknown;
		};
		if (!isLocalProvider(provider)) throw new Error("Unknown provider.");
		store.setKey(provider, typeof key === "string" ? key : null);
		updateRunner();
		return state();
	});
	handle(CHANNELS.localAddFolder, async (event) => {
		const window = BrowserWindow.fromWebContents(event.sender);
		const picked = await (window
			? dialog.showOpenDialog(window, {
					title: "Choose a project folder for local chats",
					properties: ["openDirectory"],
				})
			: dialog.showOpenDialog({ properties: ["openDirectory"] }));
		const chosen = picked.canceled ? undefined : picked.filePaths[0];
		if (!chosen) return { folder: null, state: state() };
		const folder = store.addFolder(chosen);
		updateRunner();
		return { folder, state: state() };
	});
	handle(CHANNELS.localRemoveFolder, (_event, value) => {
		if (typeof value !== "string") throw new Error("Invalid folder.");
		store.removeFolder(value);
		updateRunner();
		return state();
	});
	handle(CHANNELS.localPushApproved, async (_event, value) => {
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
		if (!store.allows(text("folder")))
			throw new Error("This computer did not pick that folder.");
		return pushApprovedLocally(text("folder"), request);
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
		if (!store.allows(folder))
			throw new Error("This computer did not pick that folder.");
		return { branch: await pushChatBranch(folder, sessionId) };
	});
	ipcMain.on(CHANNELS.localWake, (event) => {
		const url = event.senderFrame?.url;
		if (url && input.isAppUrl(url))
			worker?.postMessage({ type: "wake" } satisfies RunnerWorkerCommand);
	});

	startRunner();
	return { stop: stopRunner };
}
