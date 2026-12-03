/**
 * This computer's local-chat runner (docs/local-execution.md), off the main
 * process: it claims this device's turns from the edge and runs each with
 * ytimesy's harness (src/server/jobs/device-runner.ts). Its identity, keys
 * and folders come from the main process when it starts; the main process
 * restarts it when they change. It reports its state back.
 */
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import type { DeviceCapabilities } from "../../../../src/domain/local-capabilities.ts";
import type { LocalProvider } from "../../../../src/domain/local-route.ts";
import {
	type DeviceRunnerState,
	startDeviceRunner,
} from "../../../../src/server/jobs/device-runner.ts";
import type { LocalProgressEvent } from "../../../../src/server/jobs/turn-box-client.ts";
import {
	type BrowserToMain,
	type BrowserToWorker,
	workerBrowserLink,
} from "../browser/link.ts";

export type RunnerWorkerData = {
	readonly edgeUrl: string;
	readonly identity: string;
	readonly keys: Partial<Record<LocalProvider, string>>;
	readonly folders: readonly string[];
	/** Folders where the user turned the default-branch push guard off. */
	readonly unguardedFolders?: readonly string[];
	/** What this computer offers the web composer (ids and folder paths, no keys). */
	readonly capabilities?: DeviceCapabilities;
	readonly name: string;
	readonly platform: string;
	readonly version: string;
	readonly modelBaseUrl?: Partial<Record<LocalProvider, string>>;
	readonly pollMs?: number;
};

export type RunnerWorkerMessage =
	| { readonly type: "state"; readonly state: DeviceRunnerState }
	| { readonly type: "turn-failed" }
	/** A turn's items as they are made, for the app's own window (before the server has them). */
	| { readonly type: "turn-progress"; readonly event: LocalProgressEvent }
	/** A plan's login the runner refreshed: kept in the keychain by the main process. */
	| {
			readonly type: "save-login";
			readonly provider: LocalProvider;
			readonly login: string;
	  };

/** What the main process sends: keys and folders change in place. */
export type RunnerWorkerCommand =
	| { readonly type: "wake" }
	| { readonly type: "stop" }
	| {
			readonly type: "update";
			readonly keys: Partial<Record<LocalProvider, string>>;
			readonly folders: readonly string[];
			readonly unguardedFolders?: readonly string[];
			readonly capabilities?: DeviceCapabilities;
	  };

const data = workerData as RunnerWorkerData;
let keys = data.keys;
let offer = data.capabilities;
let folders = new Set(data.folders.map((folder) => path.resolve(folder)));
let unguarded = new Set(
	(data.unguardedFolders ?? []).map((folder) => path.resolve(folder)),
);
let failures = 0;

/** The built-in browser lives in the main process; the agent's browser tools reach it by messages. */
const browser = workerBrowserLink({
	post: (message: BrowserToMain) => parentPort?.postMessage(message),
	onAnswer: (listener) =>
		parentPort?.on("message", (message: unknown) => {
			if ((message as BrowserToWorker | null)?.type === "browser-answer")
				listener(message as BrowserToWorker);
		}),
});

const runner = startDeviceRunner({
	edgeUrl: data.edgeUrl,
	identity: data.identity,
	logins: {
		apiKey: async (provider) => keys[provider] ?? null,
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
	allowed: (folder) => folders.has(path.resolve(folder)),
	allowDefaultPush: (folder) => unguarded.has(path.resolve(folder)),
	capabilities: () => offer ?? { providers: [], folders: [] },
	name: data.name,
	platform: data.platform,
	version: data.version,
	...(data.modelBaseUrl ? { modelBaseUrl: data.modelBaseUrl } : {}),
	...(data.pollMs ? { pollMs: data.pollMs } : {}),
	onLocalProgress: (event) =>
		parentPort?.postMessage({
			type: "turn-progress",
			event,
		} satisfies RunnerWorkerMessage),
	onState: (state) =>
		parentPort?.postMessage({
			type: "state",
			state,
		} satisfies RunnerWorkerMessage),
});

parentPort?.on("message", (message: RunnerWorkerCommand) => {
	if (message?.type === "wake") runner.wake();
	if (message?.type === "update") {
		keys = message.keys;
		offer = message.capabilities ?? offer;
		folders = new Set(message.folders.map((folder) => path.resolve(folder)));
		unguarded = new Set(
			(message.unguardedFolders ?? []).map((folder) => path.resolve(folder)),
		);
		runner.wake();
		// The web list shows the change now, not at the next heartbeat.
		runner.refresh();
	}
	// Running turns finish first; nothing new is claimed meanwhile.
	if (message?.type === "stop") void runner.stop().then(() => process.exit(0));
});

process.on("unhandledRejection", () => {
	failures++;
	if (failures <= 20)
		parentPort?.postMessage({
			type: "turn-failed",
		} satisfies RunnerWorkerMessage);
});
