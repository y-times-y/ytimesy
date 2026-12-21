import {
	checkModCall,
	type ModCall,
	type ModCrash,
	modCrashDecision,
	parseFrameMessage,
} from "#/domain/mod-bridge-protocol";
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
	/** Opens a thread, as clicking its row does; false when it is not listed. */
	openThread?(id: string): boolean;
	/** Opens a file of the open chat in the right panel. */
	openFile?(path: string): boolean;
};

type Frame = {
	readonly folder: string;
	readonly manifest: WebModManifest;
	readonly kind: "logic" | "page";
	readonly onResize?: (height: number) => void;
	readonly onReady?: () => void;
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

	const reply = (
		target: Target,
		id: number,
		outcome: { result?: unknown; error?: string },
	) => target.postMessage({ ytimesyMod: 1, id, ...outcome }, "*");

	async function perform(frame: Frame, call: ModCall): Promise<unknown> {
		const { folder, manifest } = frame;
		switch (call.method) {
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
				if (frames.get(target) === record) frames.delete(target);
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
					frame.onReady?.();
					services.loaded(frame.folder);
				}
				return;
			}
			if (message.kind === "crash") return crashed(frame, message.message);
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
				return reply(target, message.id, { error: checked.reason });
			try {
				reply(target, message.id, {
					result: await perform(frame, checked.call),
				});
			} catch (error) {
				reply(target, message.id, {
					error: error instanceof Error ? error.message : "Refused.",
				});
			}
		},
		/** A frame that never said it loaded: counts as a crash while loading. */
		checkLoadTimeouts() {
			const at = now();
			for (const frame of frames.values())
				if (
					frame.loadedAt === null &&
					!frame.timedOut &&
					at - frame.registeredAt > LOAD_TIMEOUT_MS
				) {
					frame.timedOut = true;
					crashed(frame, "did not finish loading");
				}
		},
		/** The app's look changed (or is first known): every frame restyles to match. */
		setTheme(tokens: ModThemeTokens, scheme: "light" | "dark" = "dark") {
			theme = { scheme, tokens: cleanTokens(tokens) };
			for (const target of frames.keys()) sendTheme(target);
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
