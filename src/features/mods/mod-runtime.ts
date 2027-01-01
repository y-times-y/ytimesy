import {
	checkModCall,
	type ModCall,
	type ModCrash,
	modCrashDecision,
	parseFrameMessage,
} from "#/domain/mod-bridge-protocol";
import {
	MOD_DATA_LIMITS,
	type ModDataCode,
	ModDataError,
	type ModDataValue,
} from "#/domain/mod-data";
import type { ModEvent, WebModManifest } from "#/domain/mod-manifest";
import type { SurfaceCall } from "#/domain/mod-surface-calls";
import { probeMode } from "#/features/app/probe-mode";

/**
 * The app's side of every mod frame on the page: which frame is which mod
 * (by the frame's window, never by what a message claims), every call checked
 * against that mod's manifest and then done by the services the page gave,
 * events to the mods' logic frames, and crash handling (a crash while loading,
 * or three in a minute, goes back to the last working version).
 */

/** What one turn cost (the request that began it carries it), when the model reported it. */
export type TurnUsage = {
	readonly inputTokens: number | null;
	readonly outputTokens: number | null;
	readonly costUsd: number | null;
};

export type ChatView = {
	readonly chatId: string | null;
	readonly title: string;
	readonly messages: readonly {
		readonly role: "user" | "assistant";
		readonly text: string;
		/** On the person's messages: what the turn it began used. */
		readonly usage?: TurnUsage;
	}[];
	/**
	 * The agent's tool calls, oldest first: which turn (the index of the
	 * person's message that began it), the tool, its state and what it
	 * touched. Never a tool's output.
	 */
	readonly tools: readonly ModToolCall[];
};

export type ModToolCall = {
	readonly turn: number;
	readonly name: string;
	readonly status: string;
	/** The file, command or query it worked on (shortened). */
	readonly target?: string;
	readonly additions?: number;
	readonly deletions?: number;
};

/** The app's theme tokens a frame may use, by name (`--app-accent`), as CSS values. */
export type ModThemeTokens = Readonly<Record<string, string>>;
const THEME_TOKEN = /^--app-[a-z-]+$/;
const MAX_TOKEN_VALUE = 300;

function cleanTokens(tokens: ModThemeTokens): ModThemeTokens {
	const clean: Record<string, string> = {};
	for (const [name, value] of Object.entries(tokens))
		if (
			THEME_TOKEN.test(name) &&
			typeof value === "string" &&
			value.length <= MAX_TOKEN_VALUE
		)
			clean[name] = value;
	return clean;
}

/** What the page lets mods reach; each is called only after the manifest check passed. */
export type ModServices = {
	readChat(): ChatView | null;
	/** Puts text in the message box; false when there is none on screen. */
	insert(text: string): boolean;
	/** Asks the person; true only when they said yes and the message went. */
	send(modName: string, text: string): Promise<boolean>;
	/** The person's one-time yes for a mod to reach a host. */
	allowHost(folder: string, modName: string, host: string): Promise<boolean>;
	fetch(
		folder: string,
		call: Extract<ModCall, { method: "net.fetch" }>,
	): Promise<{ status: number; text: string }>;
	storage: {
		get(folder: string, key: string): string | null;
		set(folder: string, key: string, value: string): void;
		remove(folder: string, key: string): void;
	};
	setStatus(key: string, text: string): void;
	/** The mod loaded cleanly (its version becomes the one a crash goes back to). */
	loaded(folder: string): void;
	/** The mod crashed for good: go back, or turn it off. */
	crashed(folder: string, modName: string, message: string): void;
	/** The API 2 surfaces' calls (badges, the thread list, overlays); absent, they are refused. */
	surface?(folder: string, call: SurfaceCall): unknown;
	/** The thread list as parts see it (threads.read). */
	listThreads?(): unknown;
	/** The Super agents section's rows (threads.read). */
	listSuperAgents?(): unknown;
	/** Opens a thread, as clicking its row does; false when it is not listed. */
	openThread?(id: string): boolean;
	/** Opens a file of the open chat in the right panel. */
	openFile?(path: string): boolean;
	/**
	 * Live data from full-access plugins (desktop only; absent on the web, where
	 * a data call answers "needs the desktop app"). `available` says why a
	 * plugin cannot be read right now (null: it can).
	 */
	data?: {
		available(pluginId: string): ModDataCode | null;
		get(pluginId: string, key: string): Promise<ModDataValue | null>;
		call(pluginId: string, name: string, args: unknown): Promise<unknown>;
	};
};

/** One panel's subscription to one plugin key. */
type DataSub = {
	readonly plugin: string;
	readonly key: string;
	code: ModDataCode | null;
};

type Frame = {
	readonly folder: string;
	readonly manifest: WebModManifest;
	readonly kind: "logic" | "page";
	readonly onResize?: (height: number) => void;
	readonly onReady?: () => void;
	/** Its canvases lost their picture (mod-frame.ts): a scene is loaded again. */
	readonly onCanvasesLost?: () => void;
	/**
	 * Any crash of this frame is told here (a part shows the built-in one
	 * again at once; a reply block falls back to its text).
	 */
	readonly onCrash?: (message: string) => void;
	/**
	 * A frame whose crash stays its own (a reply block: the agent's text may
	 * be what broke it). The mod is not judged for it.
	 */
	readonly isolated?: boolean;
	/** A picture behind the app: its clock stops too while nobody can see the window. */
	readonly scene?: boolean;
	readonly registeredAt: number;
	loadedAt: number | null;
	timedOut?: boolean;
};

type Target = { postMessage(message: unknown, origin: string): void };

/** A crash this soon after the frame loaded still counts as a crash while loading. */
const LOAD_GRACE_MS = 5000;
export const LOAD_TIMEOUT_MS = 10_000;

export function createModRuntime(
	services: ModServices,
	now: () => number = Date.now,
) {
	const frames = new Map<Target, Frame>();
	const dataSubs = new Map<Target, Map<string, DataSub>>();
	const subKey = (plugin: string, key: string) => `${plugin}/${key}`;
	const crashes = new Map<string, ModCrash[]>();
	const reverting = new Set<string>();
	/**
	 * Frames that said they loaded. The page registers a frame again whenever
	 * the list of mods changes (another mod added); its document did not
	 * reload, so it never says "ready" again and must not time out.
	 */
	const readyAt = new WeakMap<Target, number>();
	let theme: { scheme: "light" | "dark"; tokens: ModThemeTokens } | null = null;
	const sendTheme = (target: Target) => {
		if (theme)
			target.postMessage({ ytimesyMod: 1, type: "theme", ...theme }, "*");
	};

	/** Whether anyone can see the window; pages of mods stand still while not. */
	let seen = true;
	/** Pictures a second of a scene (scene-pace.ts); other pages draw at the screen's rate. */
	let pace = 60;
	const sendSeen = (target: Target, frame: Frame) =>
		target.postMessage(
			{
				ytimesyMod: 1,
				type: "seen",
				seen,
				scene: frame.scene === true,
				...(frame.scene ? { pace } : {}),
			},
			"*",
		);

	const reply = (
		target: Target,
		id: number,
		outcome: { result?: unknown; error?: string; code?: ModDataCode },
	) => target.postMessage({ ytimesyMod: 1, id, ...outcome }, "*");

	const dataOf = () => {
		if (!services.data) throw new ModDataError("needs-desktop");
		return services.data;
	};
	const dataEvent = (
		target: Target,
		plugin: string,
		key: string,
		outcome: { data: ModDataValue } | { code: ModDataCode },
	) =>
		target.postMessage(
			{
				ytimesyMod: 1,
				type: "event",
				name: "data",
				data: { plugin, key, ...outcome },
			},
			"*",
		);

	async function perform(
		target: Target,
		frame: Frame,
		call: ModCall,
	): Promise<unknown> {
		const { folder, manifest } = frame;
		switch (call.method) {
			case "data.get": {
				const data = dataOf();
				const code = data.available(call.plugin);
				if (code) throw new ModDataError(code);
				return data.get(call.plugin, call.key);
			}
			case "data.call": {
				const data = dataOf();
				const code = data.available(call.plugin);
				if (code) throw new ModDataError(code);
				try {
					return await data.call(call.plugin, call.name, call.args);
				} catch (error) {
					if (error instanceof ModDataError) throw error;
					throw new ModDataError(
						"plugin-error",
						error instanceof Error ? error.message : undefined,
					);
				}
			}
			case "data.subscribe": {
				const data = dataOf();
				const subs = dataSubs.get(target) ?? new Map<string, DataSub>();
				dataSubs.set(target, subs);
				const id = subKey(call.plugin, call.key);
				if (!subs.has(id) && subs.size >= MOD_DATA_LIMITS.maxSubscriptions)
					throw new ModDataError(
						"bad-request",
						`At most ${MOD_DATA_LIMITS.maxSubscriptions} subscriptions.`,
					);
				const code = data.available(call.plugin);
				subs.set(id, { plugin: call.plugin, key: call.key, code });
				if (code) throw new ModDataError(code);
				return data.get(call.plugin, call.key);
			}
			case "data.unsubscribe":
				dataSubs.get(target)?.delete(subKey(call.plugin, call.key));
				return true;
			case "chat.read":
				return services.readChat();
			case "composer.insert":
				if (!services.insert(call.text))
					throw new Error("No message box is open.");
				return true;
			case "chat.send":
				return { sent: await services.send(manifest.name, call.text) };
			case "storage.get":
				return services.storage.get(folder, call.key);
			case "storage.set":
				services.storage.set(folder, call.key, call.value);
				return true;
			case "storage.remove":
				services.storage.remove(folder, call.key);
				return true;
			case "net.fetch":
				if (!(await services.allowHost(folder, manifest.name, call.host)))
					throw new Error(
						`You did not allow ${manifest.name} to reach ${call.host}.`,
					);
				return services.fetch(folder, call);
			case "status.set":
				services.setStatus(`${folder}:${call.slot}`, call.text);
				return true;
			case "threads.list": {
				// The thread list the surfaces register, else the one a part's sidebar shows.
				const listed = services.surface?.(folder, call);
				if (Array.isArray(listed) && listed.length > 0) return listed;
				return services.listThreads?.() ?? listed ?? [];
			}
			case "threads.superAgents":
				return services.listSuperAgents?.() ?? [];
			case "app.openThread":
				if (!services.openThread?.(call.id))
					throw new Error("No thread with that id.");
				return true;
			case "app.openFile":
				if (!services.openFile?.(call.path))
					throw new Error("No open chat to show that file in.");
				return true;
			default:
				if (!services.surface) throw new Error("Not available here.");
				return services.surface(folder, call);
		}
	}

	function crashed(frame: Frame, message: string) {
		frame.onCrash?.(message);
		if (frame.isolated) return;
		const at = now();
		const phase =
			frame.loadedAt === null || at - frame.loadedAt < LOAD_GRACE_MS
				? "load"
				: "run";
		const history = [
			...(crashes.get(frame.folder) ?? []),
			{ at, phase } as ModCrash,
		].slice(-10);
		crashes.set(frame.folder, history);
		if (
			modCrashDecision(history, at) !== "revert" ||
			reverting.has(frame.folder)
		)
			return;
		reverting.add(frame.folder);
		crashes.delete(frame.folder);
		services.crashed(frame.folder, frame.manifest.name, message);
	}

	return {
		/** A frame of a mod is on the page; returns its removal. */
		register(
			target: Target,
			frame: Omit<Frame, "registeredAt" | "loadedAt">,
		): () => void {
			const record: Frame = {
				...frame,
				registeredAt: now(),
				loadedAt: readyAt.get(target) ?? null,
			};
			frames.set(target, record);
			return () => {
				if (frames.get(target) === record) {
					frames.delete(target);
					dataSubs.delete(target);
				}
			};
		},
		/** The mod's files changed (a reload): it may be judged again. */
		forget(folder: string) {
			reverting.delete(folder);
			crashes.delete(folder);
		},
		/** A message from any window: ignored unless it came from a registered mod frame. */
		async handleMessage(source: unknown, data: unknown) {
			const frame = frames.get(source as Target);
			if (!frame) return;
			const message = parseFrameMessage(data);
			if (!message) return;
			if (message.kind === "ready") {
				if (frame.loadedAt === null) {
					frame.loadedAt = now();
					readyAt.set(source as Target, frame.loadedAt);
					sendTheme(source as Target);
					if (frame.scene || (!seen && frame.kind === "page"))
						sendSeen(source as Target, frame);
					frame.onReady?.();
					services.loaded(frame.folder);
				}
				return;
			}
			if (message.kind === "crash") return crashed(frame, message.message);
			if (message.kind === "canvases-lost") return frame.onCanvasesLost?.();
			if (message.kind === "resize") return frame.onResize?.(message.height);
			const target = source as Target;
			// A mod in the hidden probe window (probe-mode.ts) asks for nothing: no storage, network, send or surface.
			if (probeMode())
				return reply(target, message.id, {
					error: "A preview does not run this.",
				});
			const checked = checkModCall(
				frame.manifest,
				message.method,
				message.params,
			);
			if (!checked.ok)
				return reply(target, message.id, {
					error: checked.reason,
					...(checked.code ? { code: checked.code } : {}),
				});
			try {
				reply(target, message.id, {
					result: await perform(target, frame, checked.call),
				});
			} catch (error) {
				reply(target, message.id, {
					error: error instanceof Error ? error.message : "Refused.",
					...(error instanceof ModDataError ? { code: error.code } : {}),
				});
			}
		},
		/** A plugin published (data) or its data went away (null): every panel subscribed to it hears. */
		dataPublished(plugin: string, key: string, data: ModDataValue | null) {
			for (const [target, subs] of dataSubs) {
				const sub = subs.get(subKey(plugin, key));
				if (!sub || sub.code) continue;
				dataEvent(target, plugin, key, data ? { data } : { code: "no-data" });
			}
		},
		/**
		 * The plugins' states changed (allowed, off, crashed, safe mode): panels
		 * subscribed to a plugin hear the typed reason, or, when it is readable
		 * again, the value it has.
		 */
		async dataAvailabilityChanged() {
			const data = services.data;
			if (!data) return;
			for (const [target, subs] of dataSubs)
				for (const sub of subs.values()) {
					const code = data.available(sub.plugin);
					if (code === sub.code) continue;
					sub.code = code;
					if (code) {
						dataEvent(target, sub.plugin, sub.key, { code });
						continue;
					}
					const current = await data.get(sub.plugin, sub.key).catch(() => null);
					dataEvent(
						target,
						sub.plugin,
						sub.key,
						current ? { data: current } : { code: "no-data" },
					);
				}
		},
		/**
		 * A frame that never said it loaded: counts as a crash while loading. It
		 * says so once, and on a slow page load that can be before the page
		 * listens, so a silent frame is asked again until its time is up.
		 */
		checkLoadTimeouts() {
			const at = now();
			for (const [target, frame] of frames) {
				if (frame.loadedAt !== null || frame.timedOut) continue;
				if (at - frame.registeredAt > LOAD_TIMEOUT_MS) {
					frame.timedOut = true;
					crashed(frame, "did not finish loading");
				} else
					target.postMessage({ ytimesyMod: 1, type: "are-you-ready" }, "*");
			}
		},
		/** The app's look changed (or is first known): every frame restyles to match. */
		setTheme(tokens: ModThemeTokens, scheme: "light" | "dark" = "dark") {
			theme = { scheme, tokens: cleanTokens(tokens) };
			for (const target of frames.keys()) sendTheme(target);
		},
		/** Nobody can see the window, or it is back (window-seen.ts). A mod's logic file keeps working. */
		setSeen(next: boolean) {
			if (next === seen) return;
			seen = next;
			for (const [target, frame] of frames)
				if (frame.kind === "page") sendSeen(target, frame);
		},
		/** The person uses the window, or it rests (scene-pace.ts). */
		setPace(next: number) {
			if (next === pace) return;
			pace = next;
			for (const [target, frame] of frames)
				if (frame.scene) sendSeen(target, frame);
		},
		/**
		 * An event to the mods' frames: turn events go to the logic file and the
		 * pages of mods that list them; a slot's own event (a command, an
		 * action) only to its mod's logic file.
		 */
		emit(
			name: ModEvent | "command" | "action",
			data: unknown,
			folder?: string,
		) {
			for (const [target, frame] of frames) {
				if (frame.kind !== "logic" && folder) continue;
				if (
					folder
						? frame.folder !== folder
						: !frame.manifest.events.includes(name as ModEvent)
				)
					continue;
				target.postMessage({ ytimesyMod: 1, type: "event", name, data }, "*");
			}
		},
	};
}

export type ModRuntime = ReturnType<typeof createModRuntime>;
