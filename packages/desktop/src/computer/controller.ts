/**
 * Computer use in the main process: the switch the person sets, the helper app
 * started when first needed and stopped when idle, the native dialog, the local
 * audit list, and the service that holds the rules (service.ts). Electron is
 * injected (a dialog, an opener, a push to the page), so the lifecycle runs in
 * tests with a fake helper.
 */
import fs from "node:fs";
import path from "node:path";
import type {
	AppRef,
	ApprovalChoice,
} from "../../../../src/domain/computer-policy.ts";
import {
	type ComputerAuditEntry,
	type ComputerBanner,
	type ComputerPermissions,
	type ComputerToolName,
	type ComputerUseStatus,
	permissionLine,
} from "../../../../src/domain/local-computer.ts";
import { helperAppPath, startLaunchdHelper } from "./launchd.ts";
import { createMcpClient, type McpClient } from "./mcp-client.ts";
import {
	type ApprovalRequest,
	type ComputerHost,
	createComputerService,
	type HelperPort,
} from "./service.ts";

/** What the page hears: who holds the computer in a chat, and that the status changed. */
export type ComputerEvent =
	| {
			readonly kind: "banner";
			readonly chatId: string;
			readonly banner: ComputerBanner;
	  }
	| { readonly kind: "status" };

export type PermissionPane = "accessibility" | "screen";

const PANES: Record<PermissionPane, string> = {
	accessibility:
		"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
	screen:
		"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
};

const AUDIT_FILE = "computer-audit.json";
const ALWAYS_FILE = "computer-always-allowed.json";
const AUDIT_KEEP = 500;

/** The words the dialog uses for what the agent is about to do. */
const ACTION_WORDS: Record<ComputerToolName, string> = {
	computer_list_apps: "list apps",
	computer_list_windows: "list windows",
	computer_get_app_state: "read",
	computer_screenshot: "look at a window of",
	computer_launch_app: "open",
	computer_click: "click",
	computer_scroll: "scroll",
	computer_type: "type",
	computer_key: "press a key",
	computer_set_value: "change a field",
};

export type ComputerControllerDeps = {
	readonly platform: NodeJS.Platform;
	readonly packaged: boolean;
	readonly resourcesPath: string | undefined;
	/** The package folder when running from the sources (where computer-tools/build is). */
	readonly sourceDir: string;
	/** The app's data folder: the audit list is kept there. */
	readonly userData: string;
	readonly getEnabled: () => boolean;
	readonly setEnabled: (enabled: boolean) => void;
	/** The native dialog: only the person at this computer can answer it. */
	readonly confirm: (
		request: ApprovalRequest & { action: string },
		/** Ends the question: the dialog closes as a No (the person pressed Stop). */
		signal?: AbortSignal,
	) => Promise<ApprovalChoice>;
	readonly push: (event: ComputerEvent) => void;
	readonly openExternal: (url: string) => void;
	/** The panel over System Settings with the helper to drag in (permission-guide.ts); without it only the pane opens. */
	readonly guide?: (pane: PermissionPane) => void;
	/** A driven run (YTIMESY_DEV_COMPUTER_FAKE): computer use is part of this app on any system, with a stand-in helper. */
	readonly forceAvailable?: boolean;
	/** Tests: a fake helper start. */
	readonly start?: typeof startLaunchdHelper;
	readonly now?: () => number;
	/** The helper stops after this long without a call. */
	readonly idleMs?: number;
};

export function createComputerController(deps: ComputerControllerDeps) {
	const now = deps.now ?? Date.now;
	const start = deps.start ?? startLaunchdHelper;
	const idleMs = deps.idleMs ?? 5 * 60_000;
	const app = helperAppPath({
		platform: deps.platform,
		resourcesPath: deps.resourcesPath,
		packaged: deps.packaged,
		sourceDir: deps.sourceDir,
	});
	const available = app !== null || deps.forceAvailable === true;

	let client: McpClient | null = null;
	let stopHelper: (() => Promise<void>) | null = null;
	let starting: Promise<McpClient> | null = null;
	let idleTimer: ReturnType<typeof setTimeout> | null = null;
	let permissions: ComputerPermissions | null = null;
	let problem: string | null = null;

	const shutdownHelper = async () => {
		if (idleTimer) clearTimeout(idleTimer);
		idleTimer = null;
		const stop = stopHelper;
		client?.close();
		client = null;
		stopHelper = null;
		starting = null;
		await stop?.().catch(() => undefined);
	};
	const touch = () => {
		if (idleTimer) clearTimeout(idleTimer);
		idleTimer = setTimeout(() => void shutdownHelper(), idleMs);
		idleTimer.unref?.();
	};

	async function helperClient(): Promise<McpClient> {
		if (!app && !deps.forceAvailable)
			throw new Error("Computer use is not part of this build.");
		if (client && !client.isClosed()) {
			touch();
			return client;
		}
		if (starting) return starting;
		starting = (async () => {
			try {
				const started = await start({ app: app ?? "" });
				const next = createMcpClient(started.transport, { timeoutMs: 25_000 });
				try {
					await next.initialize();
				} catch (error) {
					next.close();
					await started.stop().catch(() => undefined);
					throw new Error(
						`The computer helper did not start. ${started.stderr()}`.trim() ||
							(error as Error).message,
					);
				}
				client = next;
				stopHelper = started.stop;
				problem = null;
				touch();
				return next;
			} catch (error) {
				problem = (error as Error).message.slice(0, 200);
				throw error;
			} finally {
				starting = null;
			}
		})();
		return starting;
	}

	async function readPermissions(): Promise<ComputerPermissions | null> {
		try {
			const helper = await helperClient();
			const result = await helper.callTool("permissions", {});
			const value = result.structuredContent as {
				accessibility?: boolean;
				screen_recording?: boolean;
			};
			permissions = {
				accessibility: value?.accessibility === true,
				screenRecording: value?.screen_recording === true,
			};
		} catch {
			permissions = null;
		}
		return permissions;
	}

	/**
	 * As macOS says it now. A running program keeps its first answer about
	 * Screen Recording, so a No is asked again of a helper just started.
	 */
	async function readPermissionsNow(): Promise<ComputerPermissions | null> {
		const read = await readPermissions();
		if (!read || read.screenRecording) return read;
		await shutdownHelper();
		return readPermissions();
	}

	// ---- the audit list: app, tool and time, never what was seen or typed ----
	const auditPath = path.join(deps.userData, AUDIT_FILE);
	let entries: ComputerAuditEntry[] = [];
	try {
		const parsed = JSON.parse(fs.readFileSync(auditPath, "utf8")) as unknown;
		if (Array.isArray(parsed))
			entries = parsed
				.filter(
					(entry): entry is ComputerAuditEntry =>
						!!entry &&
						typeof entry.at === "number" &&
						typeof entry.app === "string" &&
						typeof entry.tool === "string",
				)
				.slice(-AUDIT_KEEP);
	} catch {
		// First use: an empty list.
	}
	const saveAudit = () => {
		try {
			fs.mkdirSync(deps.userData, { recursive: true });
			fs.writeFileSync(`${auditPath}.tmp`, JSON.stringify(entries));
			fs.renameSync(`${auditPath}.tmp`, auditPath);
		} catch {
			// A read-only data folder: the list lasts until the app quits.
		}
	};

	// ---- apps the person always allows: name and bundle id, never what was seen ----
	const alwaysPath = path.join(deps.userData, ALWAYS_FILE);
	const loadAlways = (): AppRef[] => {
		try {
			const parsed = JSON.parse(fs.readFileSync(alwaysPath, "utf8")) as unknown;
			return Array.isArray(parsed)
				? parsed
						.filter(
							(entry): entry is AppRef =>
								!!entry &&
								typeof entry.name === "string" &&
								typeof entry.bundleId === "string",
						)
						.map((entry) => ({
							name: entry.name.slice(0, 200),
							bundleId: entry.bundleId.slice(0, 200),
						}))
				: [];
		} catch {
			return [];
		}
	};
	const saveAlways = (apps: readonly AppRef[]) => {
		try {
			fs.mkdirSync(deps.userData, { recursive: true });
			fs.writeFileSync(`${alwaysPath}.tmp`, JSON.stringify(apps));
			fs.renameSync(`${alwaysPath}.tmp`, alwaysPath);
		} catch {
			// A read-only data folder: the choice lasts until the app quits.
		}
	};

	const host: ComputerHost = {
		always: { load: loadAlways, save: saveAlways },
		enabled: () => available && deps.getEnabled(),
		async helper(): Promise<HelperPort> {
			const helper = await helperClient();
			return {
				call: (tool, args, signal) =>
					helper.callTool(tool, args, { signal, timeoutMs: 25_000 }),
			};
		},
		ask: (request, signal) =>
			deps.confirm({ ...request, action: ACTION_WORDS[request.tool] }, signal),
		state: (chatId, banner) => deps.push({ kind: "banner", chatId, banner }),
		audit: (entry) => {
			entries.push(entry);
			if (entries.length > AUDIT_KEEP) entries = entries.slice(-AUDIT_KEEP);
			saveAudit();
		},
		now,
	};
	const service = createComputerService(host);

	const status = (): ComputerUseStatus => ({
		available,
		enabled: available && deps.getEnabled(),
		permissions,
		problem: available ? problem : "Computer use is not part of this build.",
	});

	return {
		service,
		status,
		/** Asks the helper what macOS allowed it (starts it), then tells the page. */
		async refreshPermissions(): Promise<ComputerUseStatus> {
			if (available && deps.getEnabled()) await readPermissionsNow();
			deps.push({ kind: "status" });
			return status();
		},
		async setEnabled(enabled: boolean): Promise<ComputerUseStatus> {
			if (!available) return status();
			deps.setEnabled(enabled);
			if (enabled) await readPermissions();
			else {
				permissions = null;
				await shutdownHelper();
			}
			deps.push({ kind: "status" });
			return status();
		},
		permissionLine: () => permissionLine(permissions),
		/** The person's press: System Settings, with the panel to drag the helper from. */
		openPermissionPane(pane: PermissionPane) {
			if (app && deps.guide) deps.guide(pane);
			else deps.openExternal(PANES[pane]);
		},
		/** System Settings alone (the panel itself asks for it). */
		openPane: (pane: PermissionPane) => deps.openExternal(PANES[pane]),
		/** For the panel: Accessibility changes under a running helper, Screen Recording needs a new one. */
		permissionsFor: (pane: PermissionPane) =>
			pane === "screen" ? readPermissionsNow() : readPermissions(),
		helperApp: app,
		audit: (): ComputerAuditEntry[] => [...entries].reverse(),
		/** The apps the person always allowed, for Settings. */
		alwaysAllowed: (): readonly AppRef[] => service.alwaysAllowed(),
		/** Settings › Remove: the app is asked about again. */
		removeAlwaysAllowed(appKey: string) {
			service.revokeAlways(appKey);
			deps.push({ kind: "status" });
		},
		clearAudit() {
			entries = [];
			saveAudit();
		},
		banner: (chatId: string) => service.banner(chatId),
		stop: (chatId: string) => service.stop(chatId),
		handBack: (chatId: string) => service.handBack(chatId),
		forgetChat: (chatId: string) => service.forgetChat(chatId),
		shutdown: shutdownHelper,
	};
}

export type ComputerController = ReturnType<typeof createComputerController>;
