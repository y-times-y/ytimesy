import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { IpcMainInvokeEvent } from "electron";
import { checkModCall } from "../../../../src/domain/mod-bridge-protocol.ts";
import {
	DATA_NAME,
	type ModDataAnswer,
} from "../../../../src/domain/mod-data.ts";
import { loadMod } from "../../../../src/domain/mod-registry.ts";
import {
	type ReplyRenderer,
	replyRenderersOf,
} from "../../../../src/domain/mod-reply-blocks.ts";
import type {
	ModsSnapshot,
	SafeModeReason,
	SafeModeState,
} from "../../../../src/domain/mods-bridge.ts";
import {
	MOD_API_SECTIONS,
	modsGuideFiles,
	PLUGIN_API_SECTIONS,
} from "../../../../src/domain/mods-guide.ts";
import {
	type InspectInput,
	LOOK_SCREENS,
	type LookScreen,
} from "../../../../src/domain/mods-self-check.ts";
import type {
	PluginApprovalAnswer,
	PluginApprovalRequest,
} from "../../../../src/domain/plugin-approval.ts";
import { CHANNELS } from "../channels.ts";
import type { PluginToolOffer } from "../local/runner-worker.ts";
import { createDataHub } from "../plugins/data-hub.ts";
import {
	createPluginHost,
	type PluginProcess,
} from "../plugins/plugin-host.ts";
import type { PluginHookName } from "../plugins/plugin-protocol.ts";
import { createPluginsService } from "../plugins/plugins-service.ts";
import { createAppCustomize } from "./app-customize.ts";
import { type ModsFolder, modsFolder, readModSources } from "./mods-folder.ts";
import {
	type ModsRepo,
	modsDirectory,
	openModsRepo,
	readStylesIn,
} from "./mods-repo.ts";
import {
	readSavedSafeMode,
	safeModeAtLaunch,
	saveSafeMode,
} from "./safe-mode.ts";
import {
	createCustomizeGuard,
	type SelfCheckPage,
} from "./self-check-guard.ts";

/** Saves land in bursts (an editor, an agent writing several files): one reload per burst. */
const RELOAD_DEBOUNCE_MS = 150;
const LABEL_MAX = 80;

type Ipc = {
	handle(
		channel: string,
		run: (event: IpcMainInvokeEvent, value: unknown) => unknown,
	): void;
};

/** The model's inspect input, cleaned: a point, a selector or the map, and a screen. */
function inspectRequest(value: unknown): InspectInput {
	const input = object(value);
	const point = object(input.point);
	const x = Number(point.x);
	const y = Number(point.y);
	return {
		...(Number.isFinite(x) && Number.isFinite(y) ? { point: { x, y } } : {}),
		...(typeof input.selector === "string" && input.selector.trim()
			? { selector: input.selector.slice(0, 300) }
			: {}),
		...(input.map === true ? { map: true } : {}),
		...(typeof input.screen === "string" &&
		(LOOK_SCREENS as readonly string[]).includes(input.screen)
			? { screen: input.screen as LookScreen }
			: {}),
	};
}

const object = (value: unknown) =>
	(value && typeof value === "object" ? value : {}) as Record<string, unknown>;

/** "After: <the person's request>" from a settled turn's items (its first user message). */
export function turnCheckpointLabel(items: readonly unknown[]) {
	const asked = items
		.map(object)
		.find(
			(item) => item.kind === "userMessage" && typeof item.text === "string",
		);
	const text = String(asked?.text ?? "")
		.replace(/\s+/g, " ")
		.trim();
	if (!text) return "After an agent turn";
	return `After: ${text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1)}…` : text}`;
}

function readOff(file: string): Set<string> {
	try {
		const value = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
		return new Set(
			Array.isArray(value)
				? value.filter((item) => typeof item === "string")
				: [],
		);
	} catch {
		return new Set();
	}
}

const FETCH_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_CHARS = 1_000_000;

/**
 * A mod's `net.fetch`, made here and not in the page: no cookies or session
 * of the app go with it. The page checked the call already; the manifest is
 * read from disk and checked again, so a page cannot widen it.
 */
export async function modFetch(
	folders: ModsFolder,
	folder: string,
	request: Record<string, unknown>,
	fetcher: typeof fetch = fetch,
) {
	const source = folders.read().find((mod) => mod.folder === folder);
	const mod = source ? loadMod(source) : null;
	if (!mod?.ok) throw new Error("This mod is not installed.");
	const checked = checkModCall(mod.manifest, "net.fetch", request);
	if (!checked.ok || checked.call.method !== "net.fetch")
		throw new Error(checked.ok ? "Refused." : checked.reason);
	const call = checked.call;
	const response = await fetcher(call.url, {
		method: call.httpMethod,
		headers: call.headers,
		...(call.body !== null ? { body: call.body } : {}),
		credentials: "omit",
		// Never followed: a redirect could leave the listed host. It comes back as a non-OK answer.
		redirect: "manual",
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
	});
	const text = (await response.text()).slice(0, MAX_RESPONSE_CHARS);
	return { status: response.status, text };
}

/**
 * The customizations service of the main process: the mods folder (a git
 * repo), its watcher (hot reload), safe mode, and the page's IPC. Every
 * handler checks the sender is the app's own page first.
 */
export async function startMods(input: {
	readonly ipc: Ipc;
	readonly fromApp: (event: IpcMainInvokeEvent) => void;
	readonly userData: string;
	readonly argv: readonly string[];
	/** Sends to the app's own page(s) only. */
	readonly sendToApp: (channel: string, value: unknown) => void;
	/** Makes the mods folder a local-chat project folder (the local host; null before it started). */
	readonly allowModsFolder: () => string | null;
	/** Safe mode or the count changed (the menu shows both). */
	readonly onChanged?: () => void;
	/** A full-access plugin's own process (an Electron utility process); absent: no plugins. */
	readonly spawnPlugin?: (folder: string) => PluginProcess;
	/** The running plugins' tools, for this computer's chats. */
	readonly onPluginTools?: (tools: readonly PluginToolOffer[]) => void;
	/** The running mods' reply-block renderers (none in safe mode), for this computer's local-only chats. */
	readonly onReplyRenderers?: (renderers: readonly ReplyRenderer[]) => void;
	/** The app's page, for the Customize chat's self-check (self-check-page.ts); absent: no checks. */
	readonly selfCheckPage?: (push: () => number) => SelfCheckPage | null;
}) {
	const root = modsDirectory(input.userData);
	const stateFile = path.join(input.userData, "mods-state.json");
	const guide = modsGuideFiles([...MOD_API_SECTIONS, ...PLUGIN_API_SECTIONS]);
	const repo: ModsRepo = await openModsRepo(root, guide);
	let safeMode: SafeModeState = safeModeAtLaunch(
		input.argv,
		readSavedSafeMode(stateFile),
	);

	const folders = modsFolder(repo);
	const offFile = path.join(input.userData, "mods-off.json");
	let off = readOff(offFile);
	const saveOff = (next: ReadonlySet<string>) => {
		off = new Set(next);
		fs.writeFileSync(offFile, JSON.stringify([...off].sort()));
	};

	// Full-access plugins (plugins/): each in its own process, only once allowed.
	let pushLater: () => void = () => undefined;
	// What plugins publish for panels (mod-data.ts): kept here, cleared when a plugin stops.
	const data = createDataHub({
		onEvent: (event) => input.sendToApp(CHANNELS.modsData, event),
	});
	const plugins = input.spawnPlugin
		? createPluginsService({
				root,
				stateFile: path.join(input.userData, "plugins-trust.json"),
				host: createPluginHost({
					spawn: input.spawnPlugin,
					data,
					onChange: () => pushLater(),
				}),
				sources: () => folders.read(),
				safeMode: () => safeMode.on,
				off: () => off,
				onTools: (tools) =>
					input.onPluginTools?.(
						tools.map(({ name, description, inputSchema }) => ({
							name,
							description,
							inputSchema,
						})),
					),
			})
		: null;

	// Approval cards for plugins an agent wrote: the page shows them from the snapshot and answers with a click.
	const approvals = new Map<
		string,
		{
			readonly request: PluginApprovalRequest;
			readonly resolve: (answer: PluginApprovalAnswer) => void;
		}
	>();
	const APPROVAL_WAIT_MS = 10 * 60_000;
	type Verdict = {
		readonly status: "approved" | "declined" | "failed";
		readonly note: string;
	};
	const approveNow = async (folder: string): Promise<Verdict> => {
		const view = await plugins?.approve(folder);
		push();
		if (view?.state === "running")
			return {
				status: "approved",
				note: "Approved: the plugin is running now. Its data and tools are live.",
			};
		return {
			status: "failed",
			note: `Approved, but the plugin did not start: ${view?.message ?? view?.state ?? "unknown"}. Fix the plugin and ask again.`,
		};
	};
	const askApproval = async (folder: string): Promise<Verdict> => {
		if (!plugins)
			return { status: "failed", note: "Plugins are not available here." };
		if (safeMode.on)
			return {
				status: "declined",
				note: "Safe mode is on, so no plugin runs. Tell the person to turn it off in Settings, Mods.",
			};
		const request = plugins.describe(folder);
		if (!request) return { status: "failed", note: `No plugin ${folder}.` };
		if (!plugins.needsApproval(folder))
			return { status: "approved", note: "Already approved and running." };
		if (plugins.autoApprove()) return approveNow(folder);
		const id = randomUUID();
		const answer = await new Promise<PluginApprovalAnswer>((resolve) => {
			const timer = setTimeout(() => finish("decline"), APPROVAL_WAIT_MS);
			const finish = (value: PluginApprovalAnswer) => {
				clearTimeout(timer);
				approvals.delete(id);
				resolve(value);
			};
			approvals.set(id, { request: { ...request, id }, resolve: finish });
			push();
		});
		push();
		if (answer === "decline")
			return {
				status: "declined",
				note: "The person did not approve the plugin. It is written but does not run. Say so, and offer what they can do: approve it later in Settings, Mods, or change what it does.",
			};
		if (answer === "always") plugins.setAutoApprove(true);
		return approveNow(folder);
	};

	/** Each snapshot sent is numbered: the page says which one it shows (self-check). */
	let stamp = 0;
	const snapshot = (): ModsSnapshot => ({
		stamp: ++stamp,
		folder: root,
		safeMode,
		styles: repo.readStyles(),
		mods: folders.read(),
		off: [...off].sort(),
		...(plugins
			? {
					allowPlugins: plugins.allowed(),
					autoApprovePlugins: plugins.autoApprove(),
					pluginApprovals: [...approvals.values()].map((a) => a.request),
					plugins: plugins.views(),
				}
			: {}),
	});
	const renderers = () =>
		input.onReplyRenderers?.(
			safeMode.on
				? []
				: replyRenderersOf({ styles: [], mods: folders.read(), off: [...off] }),
		);
	const push = () => {
		const sent = snapshot();
		input.sendToApp(CHANNELS.modsChanged, sent);
		input.onChanged?.();
		void plugins?.sync();
		renderers();
		return sent.stamp ?? 0;
	};
	renderers();
	let pushTimer: NodeJS.Timeout | undefined;
	// A plugin's state changed (started, crashed): the page hears it, without syncing again.
	pushLater = () => {
		clearTimeout(pushTimer);
		pushTimer = setTimeout(() => {
			input.sendToApp(CHANNELS.modsChanged, snapshot());
			input.onChanged?.();
		}, 50);
	};

	let timer: NodeJS.Timeout | undefined;
	let watcher: fs.FSWatcher | undefined;
	try {
		watcher = fs.watch(root, { recursive: true }, (_event, file) => {
			const name = String(file ?? "");
			if (name === ".git" || name.startsWith(`.git${path.sep}`)) return;
			clearTimeout(timer);
			timer = setTimeout(push, RELOAD_DEBOUNCE_MS);
		});
		watcher.on("error", () => undefined);
	} catch {
		// No recursive watch on this system: changes show on the next read.
	}

	const setSafeMode = (on: boolean, reason: SafeModeReason) => {
		safeMode = on ? { on: true, reason } : { on: false, reason: null };
		saveSafeMode(stateFile, on ? reason : null);
		push();
		return safeMode;
	};

	// The Customize chat's self-check: what a change did to the page, as
	// information for the agent; the last good version goes back only when the
	// page is broken at the end of the turn.
	/** Turns that changed the app and have not ended yet (see checkpointAfterTurn). */
	const openCustomizeTurns = new Set<string>();
	const guard = createCustomizeGuard({
		page: () => input.selfCheckPage?.(push) ?? null,
		dirty: () => repo.dirty(),
		status: () => repo.status(),
		lastGood: async () => {
			const saved = await repo.saved();
			try {
				return {
					...snapshot(),
					styles: readStylesIn(saved.root),
					mods: readModSources(saved.root),
				};
			} finally {
				saved.done();
			}
		},
		current: () => ({
			styles: readStylesIn(root),
			mods: readModSources(root),
		}),
		revert: async () => {
			await repo.discard();
			push();
		},
		review: (review) => input.sendToApp(CHANNELS.modsReview, review),
	});

	const { ipc, fromApp } = input;
	const handle = (
		channel: string,
		run: (value: Record<string, unknown>) => unknown,
	) =>
		ipc.handle(channel, (event, value) => {
			fromApp(event);
			return run(object(value));
		});
	handle(CHANNELS.modsRead, () => snapshot());
	handle(CHANNELS.modsPrepareCustomize, () => {
		const folder = input.allowModsFolder();
		if (!folder)
			throw new Error("Local chats are not ready on this computer yet.");
		return { folder };
	});
	handle(CHANNELS.modsUndo, async () => {
		const result = await repo.undo();
		push();
		return result;
	});
	handle(CHANNELS.modsHistory, ({ path: relative }) =>
		repo.history(
			typeof relative === "string" && relative ? relative : undefined,
		),
	);
	handle(CHANNELS.modsRestore, async ({ path: relative, hash }) => {
		if (typeof relative !== "string" || typeof hash !== "string")
			throw new Error("Pick a version to restore.");
		await repo.restore(relative, hash);
		push();
	});
	handle(CHANNELS.modsSetSafeMode, ({ on }) =>
		setSafeMode(on === true, "settings"),
	);
	handle(CHANNELS.modsSafeModeShortcut, () =>
		setSafeMode(!safeMode.on, "shortcut"),
	);
	const folderOf = (value: unknown) => {
		if (typeof value !== "string") throw new Error("Not a mod.");
		return value;
	};
	const andPush = async <T>(work: Promise<T>) => {
		const result = await work;
		push();
		return result;
	};
	handle(CHANNELS.modsMarkGood, ({ folder }) =>
		folders.markGood(folderOf(folder)),
	);
	handle(CHANNELS.modsCrashed, async ({ folder }) => {
		const name = folderOf(folder);
		const { action } = await folders.revertToGood(name);
		if (action === "reverted") {
			push();
			return { action: "reverted" as const };
		}
		// Nothing ever worked: the mod is turned off, its files stay.
		saveOff(new Set([...off, name]));
		push();
		return { action: "turned-off" as const };
	});
	handle(CHANNELS.modsSetOn, ({ folder, on }) => {
		const name = folderOf(folder);
		const next = new Set(off);
		if (on === true) next.delete(name);
		else next.add(name);
		saveOff(next);
		push();
	});
	handle(CHANNELS.modsReset, ({ folder }) =>
		andPush(folders.reset(folderOf(folder))),
	);
	handle(CHANNELS.modsRemove, ({ folder }) =>
		andPush(folders.remove(folderOf(folder))),
	);
	handle(CHANNELS.modsAdd, ({ folder, files }) => {
		const name = folderOf(folder);
		const texts = object(files);
		for (const value of Object.values(texts))
			if (typeof value !== "string") throw new Error("Not a mod's files.");
		return andPush(
			folders.add(name, texts as Record<string, string>, `Added ${name}`),
		);
	});
	handle(CHANNELS.modsPreviewInstall, ({ address }) => {
		if (typeof address !== "string") throw new Error("Paste a git address.");
		return folders.previewInstall(address);
	});
	handle(CHANNELS.modsConfirmInstall, async ({ token }) => {
		const installed = await folders.confirmInstall(String(token));
		// New code from elsewhere is never trusted from before.
		await plugins?.forget(installed.folder);
		const next = new Set(off);
		next.delete(installed.folder);
		saveOff(next);
		push();
		return installed;
	});
	handle(CHANNELS.modsCancelInstall, ({ token }) =>
		folders.cancelInstall(String(token)),
	);
	handle(CHANNELS.modsFetch, ({ folder, request }) =>
		modFetch(folders, folderOf(folder), object(request)),
	);
	// Live data for panels: the page checked the mod's manifest; a plugin that is not running has no data.
	const dataName = (value: unknown) =>
		typeof value === "string" && DATA_NAME.test(value) ? value : null;
	handle(CHANNELS.modsDataGet, ({ plugin, key }): ModDataAnswer => {
		const folder = dataName(plugin);
		const name = dataName(key);
		if (!folder || !name) return { ok: false, code: "bad-request" };
		const found = data.get(folder, name);
		return found
			? { ok: true, value: found.value, at: found.at }
			: { ok: true, value: null };
	});
	handle(
		CHANNELS.modsDataCall,
		async ({ plugin, name, args }): Promise<ModDataAnswer> => {
			const folder = dataName(plugin);
			const handler = dataName(name);
			if (!folder || !handler || !plugins)
				return { ok: false, code: "bad-request" };
			try {
				return {
					ok: true,
					value: await plugins.dataCall(folder, handler, args),
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : "failed";
				return {
					ok: false,
					code: /not running|stopped|turned off/i.test(message)
						? "plugin-not-running"
						: "plugin-error",
					message: message.slice(0, 300),
				};
			}
		},
	);
	handle(CHANNELS.modsPluginApprovalAnswer, ({ id, answer }) => {
		const waiting = typeof id === "string" ? approvals.get(id) : undefined;
		if (!waiting) return;
		waiting.resolve(
			answer === "approve" || answer === "always" ? answer : "decline",
		);
	});
	handle(CHANNELS.modsSetAutoApprovePlugins, ({ on }) => {
		plugins?.setAutoApprove(on === true);
		push();
	});
	handle(CHANNELS.pluginsSetAllowed, async ({ on }) => {
		await plugins?.setAllowed(on === true);
		push();
	});
	handle(CHANNELS.pluginsTrust, async ({ folder, on }) => {
		await plugins?.trust(folderOf(folder), on === true);
		push();
	});
	void plugins?.sync();

	// Any chat on this computer changes the app through these typed calls (app-customize.ts).
	const appCustomize = createAppCustomize({
		repo,
		guide: () =>
			guide.find((file) => file.path.endsWith("SKILL.md"))?.text ?? "",
		safeMode: () => safeMode.on,
		onChanged: () => push(),
		...(plugins
			? {
					plugins: {
						trusted: (folder: string) => plugins.isTrusted(folder),
						revoke: (folder: string) => void plugins.trust(folder, false),
						approve: askApproval,
					},
				}
			: {}),
	});

	return {
		repo,
		snapshot,
		/** Runs a chat's app_customize call on the mods folder. */
		appCustomize,
		safeMode: () => safeMode,
		setSafeMode,
		/** Customize turns and how often look ran, for Help > Diagnostics (counts only). */
		customizeStats: () => guard.stats(),
		/** How many customizations would apply now: styles, and mods that are on. */
		count: () =>
			repo.readStyles().length +
			folders.read().filter((mod) => !off.has(mod.folder)).length,
		/** One version per agent turn: what the turn left in the folder, under the person's request. */
		checkpointAfterTurn: async (items: readonly unknown[], turnId?: string) => {
			// Another chat's turn (a Super agent's wake) ending while a Customize turn
			// is still changing the app must not save its unfinished change as a
			// version: the self-check's revert goes back to the last saved one. The
			// Customize turn's own end saves it.
			if (
				turnId &&
				!openCustomizeTurns.delete(turnId) &&
				openCustomizeTurns.size
			)
				return;
			const made = await repo
				.checkpoint(turnCheckpointLabel(items))
				.catch(() => null);
			if (made?.committed) push();
		},
		/** The Customize chat's calls (the local runner asks): its self-check and look tool. */
		customize: async (call: {
			readonly op: "start" | "afterTool" | "beforeFinish" | "look" | "inspect";
			readonly turnId: string;
			readonly tool?: string;
			readonly screens?: readonly string[];
			readonly inspect?: unknown;
		}): Promise<unknown> => {
			if (safeMode.on) return null;
			if (call.op === "start") {
				openCustomizeTurns.add(call.turnId);
				return guard.start(call.turnId);
			}
			const noted = (note: string | null) => {
				if (note) console.info(`[mods self-check] ${call.op}: ${note}`);
				return note;
			};
			if (call.op === "afterTool")
				return noted(await guard.afterTool(call.turnId, call.tool ?? ""));
			if (call.op === "beforeFinish")
				return noted(await guard.beforeFinish(call.turnId));
			if (call.op === "inspect")
				return guard.inspect(inspectRequest(call.inspect));
			return guard.look(
				(call.screens ?? []).filter((screen): screen is LookScreen =>
					(LOOK_SCREENS as readonly string[]).includes(screen),
				),
			);
		},
		/** Runs a plugin tool for a chat (the local runner asks). */
		pluginCall: plugins
			? (name: string, toolInput: unknown, cwd: string | null) =>
					plugins.call(name, toolInput, cwd)
			: undefined,
		pluginHook: (event: PluginHookName, data: unknown) =>
			plugins?.hook(event, data),
		stop: () => {
			clearTimeout(timer);
			clearTimeout(pushTimer);
			watcher?.close();
			plugins?.stop();
		},
	};
}

export type ModsService = Awaited<ReturnType<typeof startMods>>;
