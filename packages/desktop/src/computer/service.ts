/**
 * Computer use's brain, in the main process: whether the person turned it on,
 * which turn may use it, which app a call is about, whether the person said yes
 * to that app (a native dialog the person alone can answer), what text and
 * images may reach the model, and the limits. Electron and the helper stay out
 * of this file: a `ComputerHost` starts the helper and asks the person, so the
 * rules run the same in tests with a fake helper.
 *
 * - off by default; only a turn the person started here uses it without a fresh
 *   yes for every app (a turn started from a phone, the web or the Y2 asks
 *   again, in its own turn);
 * - an app is asked about the first time the agent acts on it, and answered
 *   Allow once, Allow this app for this chat, or Deny; password managers,
 *   Keychain, System Settings and our own app are never available;
 * - the person can press Stop: the call in flight ends and every call fails
 *   with a readable reason until they hand it back;
 * - calls and actions are capped per turn, every call times out, and the audit
 *   list holds the app, the tool and the time, never what was seen or typed.
 */
import {
	type AppRef,
	type ApprovalChoice,
	appTier,
	createApprovals,
	redactedAppText,
} from "../../../../src/domain/computer-policy.ts";
import {
	COMPUTER_LIMITS,
	COMPUTER_TOOLS,
	type ComputerAnswer,
	type ComputerAuditEntry,
	type ComputerBanner,
	type ComputerCall,
	type ComputerToolName,
	type TurnOrigin,
} from "../../../../src/domain/local-computer.ts";
import type { McpToolResult } from "./mcp-client.ts";

export type HelperPort = {
	call(
		tool: string,
		args: Record<string, unknown>,
		signal: AbortSignal,
	): Promise<McpToolResult>;
};

export type ApprovalRequest = {
	readonly chatId: string;
	readonly app: AppRef;
	readonly tier: "normal" | "sensitive";
	readonly origin: TurnOrigin;
	readonly tool: ComputerToolName;
};

export interface ComputerHost {
	/** The person's switch. */
	enabled(): boolean;
	/** The helper, started when first needed; rejects with a plain reason. */
	helper(): Promise<HelperPort>;
	/**
	 * The native dialog: only the person at this computer can answer it. The
	 * signal ends it when the person presses Stop (the dialog closes as a No).
	 */
	ask(request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalChoice>;
	/** Tells the chat's banner who holds the computer. */
	state(chatId: string, banner: ComputerBanner): void;
	/** The local audit list. */
	audit(entry: ComputerAuditEntry): void;
	/** Apps the person chose to always allow: read at start, saved on every change. */
	always?: {
		load(): readonly AppRef[];
		save(apps: readonly AppRef[]): void;
	};
	now?(): number;
}

type Turn = {
	turnId: string;
	origin: TurnOrigin;
	calls: number;
	actions: number;
};

type Chat = {
	turn: Turn | null;
	userControl: boolean;
	/** Calls of this chat in flight (they run one at a time, plus any waiting). */
	calling: number;
	/** The person has not answered an approval dialog yet. */
	asking: boolean;
	app: string | null;
	abort: AbortController | null;
	/** Calls run one at a time per chat. */
	queue: Promise<unknown>;
};

type Window = {
	id: number;
	pid: number;
	app: string;
	bundleId: string;
	title: string;
	bounds: unknown;
};
type InstalledApp = {
	name: string;
	id: string;
	running: boolean;
	pid: number;
};

const fail = (error: string): ComputerAnswer => ({ ok: false, error });
const text = (value: unknown, max = 500): string =>
	typeof value === "string" ? value.slice(0, max) : "";
const int = (value: unknown): number | null =>
	typeof value === "number" && Number.isInteger(value) ? value : null;
const num = (value: unknown): number | null =>
	typeof value === "number" && Number.isFinite(value) ? value : null;

export function createComputerService(host: ComputerHost) {
	const chats = new Map<string, Chat>();
	const approvals = createApprovals({
		always: host.always?.load() ?? [],
		onAlwaysChange: (apps) => host.always?.save(apps),
	});
	const now = host.now ?? Date.now;

	const chat = (id: string): Chat => {
		let value = chats.get(id);
		if (!value) {
			value = {
				turn: null,
				userControl: false,
				calling: 0,
				asking: false,
				app: null,
				abort: null,
				queue: Promise.resolve(),
			};
			chats.set(id, value);
		}
		return value;
	};
	/**
	 * What the chat's banner shows: the agent holds the computer only while a
	 * call is in flight or the person has not answered its approval dialog,
	 * never for a turn that does not touch the computer.
	 */
	const bannerOf = (value: Chat | undefined): ComputerBanner => {
		const active = value ? value.calling > 0 || value.asking : false;
		return {
			agentActive: active,
			asking: value ? value.asking : false,
			userControl: value?.userControl ?? false,
			app: active ? (value?.app ?? null) : null,
		};
	};
	const publish = (id: string) => {
		const value = chats.get(id);
		if (value) host.state(id, bannerOf(value));
	};
	const audit = (
		chatId: string,
		app: string,
		tool: ComputerToolName,
		outcome: ComputerAuditEntry["outcome"],
	) => host.audit({ at: now(), chatId, app, tool, outcome });

	// A short-lived view of what is installed and open, to name the app a call is about.
	let appsAt = 0;
	let apps: InstalledApp[] = [];
	let windows: Window[] = [];

	async function listApps(
		helper: HelperPort,
		signal: AbortSignal,
	): Promise<InstalledApp[]> {
		if (now() - appsAt < 5_000 && apps.length) return apps;
		const all: InstalledApp[] = [];
		for (let offset = 0; offset < 600; offset += 100) {
			const result = await helper.call(
				"list_apps",
				{ offset, page_size: 100 },
				signal,
			);
			const page = result.structuredContent as {
				apps?: {
					displayName?: string;
					id?: string;
					isRunning?: boolean;
					pid?: number;
				}[];
				total?: number;
			};
			for (const entry of page.apps ?? [])
				all.push({
					name: text(entry.displayName, 200),
					id: text(entry.id, 200),
					running: entry.isRunning === true,
					pid: int(entry.pid) ?? 0,
				});
			if (!page.total || all.length >= page.total) break;
		}
		apps = all;
		appsAt = now();
		return apps;
	}

	async function listWindows(
		helper: HelperPort,
		signal: AbortSignal,
	): Promise<Window[]> {
		const result = await helper.call(
			"list_windows",
			{ offset: 0, page_size: 100 },
			signal,
		);
		const page = result.structuredContent as {
			windows?: {
				id?: number;
				pid?: number;
				app?: string;
				bundle_id?: string;
				title?: string;
				bounds?: unknown;
			}[];
		};
		windows = (page.windows ?? []).map((entry) => ({
			id: int(entry.id) ?? 0,
			pid: int(entry.pid) ?? 0,
			app: text(entry.app, 200),
			bundleId: text(entry.bundle_id, 200),
			title: text(entry.title, 300),
			bounds: entry.bounds,
		}));
		return windows;
	}

	/** The one app a call names: by name or bundle id (exact, then a single prefix match). */
	async function resolveApp(
		helper: HelperPort,
		signal: AbortSignal,
		identifier: string,
	): Promise<(AppRef & { pid: number }) | null> {
		const wanted = identifier.trim().toLowerCase();
		if (!wanted) return null;
		const all = await listApps(helper, signal);
		const exact = all.filter(
			(app) =>
				app.name.toLowerCase() === wanted || app.id.toLowerCase() === wanted,
		);
		const pool =
			exact.length > 0
				? exact
				: all.filter((app) => app.name.toLowerCase().startsWith(wanted));
		if (pool.length === 0) return null;
		// Several matches: prefer the running one; otherwise the answer would be a guess.
		const running = pool.filter((app) => app.running);
		const pick =
			pool.length === 1 ? pool[0] : running.length === 1 ? running[0] : null;
		return pick ? { name: pick.name, bundleId: pick.id, pid: pick.pid } : null;
	}

	/** Approval for one app and tool: the verdict, asking the person when needed. */
	async function approve(
		chatId: string,
		turn: Turn,
		app: AppRef,
		tool: ComputerToolName,
		signal: AbortSignal,
	): Promise<{ ok: true } | { ok: false; error: string }> {
		const verdict = approvals.verdict(chatId, turn.turnId, turn.origin, app);
		if (verdict === "blocked") {
			audit(chatId, app.name, tool, "blocked");
			return {
				ok: false,
				error: `${app.name} is never available to the agent.`,
			};
		}
		if (verdict === "allowed") return { ok: true };
		const tier = appTier(app) === "sensitive" ? "sensitive" : "normal";
		// The banner (and its Stop button) show for the whole wait, with the app named.
		const holder = chat(chatId);
		holder.app = app.name;
		holder.asking = true;
		publish(chatId);
		let choice: ApprovalChoice;
		try {
			choice = await host.ask(
				{ chatId, app, tier, origin: turn.origin, tool },
				signal,
			);
		} finally {
			holder.asking = false;
			publish(chatId);
		}
		// Stop closed the dialog as a No: that is the person's Stop, not a refusal to record.
		if (signal.aborted)
			return {
				ok: false,
				error: "The person stopped the agent's use of the computer.",
			};
		if (choice === "deny") {
			audit(chatId, app.name, tool, "denied");
			return {
				ok: false,
				error: `The person did not allow the agent to use ${app.name}. Do not try again unless they ask.`,
			};
		}
		approvals.grant(chatId, turn.turnId, turn.origin, app, choice);
		return { ok: true };
	}

	function image(result: McpToolResult): string | null {
		const part = result.content.find((entry) => entry.type === "image");
		return part?.data ?? null;
	}

	async function run(
		chatId: string,
		turn: Turn,
		call: ComputerCall,
		signal: AbortSignal,
	): Promise<ComputerAnswer> {
		const spec = COMPUTER_TOOLS[call.tool];
		const args = call.args;
		let helper: HelperPort;
		try {
			helper = await host.helper();
		} catch (error) {
			return fail((error as Error).message);
		}
		const value = chat(chatId);

		if (call.tool === "computer_list_apps") {
			const all = (await listApps(helper, signal)).filter(
				(app) => appTier({ name: app.name, bundleId: app.id }) !== "blocked",
			);
			const offset = Math.max(0, int(args.offset) ?? 0);
			const size = Math.min(100, Math.max(1, int(args.page_size) ?? 25));
			return {
				ok: true,
				result: {
					apps: all.slice(offset, offset + size),
					total: all.length,
					offset,
				},
			};
		}
		if (call.tool === "computer_list_windows") {
			const all = (await listWindows(helper, signal)).filter(
				(window) =>
					appTier({ name: window.app, bundleId: window.bundleId }) !==
					"blocked",
			);
			return {
				ok: true,
				result: { windows: all.slice(0, 100), total: all.length },
			};
		}

		// Everything else is about one app.
		let target: (AppRef & { pid: number }) | null = null;
		if (call.tool === "computer_screenshot") {
			const id = int(args.window_id);
			if (id === null || id < 1)
				return fail(
					"window_id must be a window id from computer_list_windows.",
				);
			let window = windows.find((entry) => entry.id === id);
			if (!window) {
				await listWindows(helper, signal);
				window = windows.find((entry) => entry.id === id);
			}
			if (!window)
				return fail("Unknown window. Call computer_list_windows first.");
			target = { name: window.app, bundleId: window.bundleId, pid: window.pid };
		} else {
			target = await resolveApp(helper, signal, text(args.app, 200));
			if (!target)
				return fail(
					"Unknown app. Use computer_list_apps for the name or bundle id.",
				);
		}
		const approved = await approve(chatId, turn, target, call.tool, signal);
		if (!approved.ok) return fail(approved.error);
		// An action on an app that is not running needs it launched first, except
		// computer_launch_app and computer_get_app_state (which starts it itself).
		signal.throwIfAborted();
		value.app = target.name;
		publish(chatId);

		const helperArgs = ((): Record<string, unknown> | string => {
			switch (call.tool) {
				case "computer_get_app_state":
					return { app: target.bundleId };
				case "computer_screenshot":
					return { window_id: int(args.window_id) };
				case "computer_launch_app":
					return { bundle_id: target.bundleId };
				case "computer_click": {
					const out: Record<string, unknown> = { pid: target.pid };
					const x = num(args.x);
					const y = num(args.y);
					const index = int(args.element_index);
					if (x !== null && y !== null) {
						out.x = x;
						out.y = y;
					}
					if (index !== null) out.element_index = index;
					if (typeof args.button === "string") out.button = args.button;
					const count = int(args.count);
					if (count !== null) out.count = count;
					return out;
				}
				case "computer_scroll": {
					const out: Record<string, unknown> = { pid: target.pid };
					for (const field of ["x", "y"] as const) {
						const n = num(args[field]);
						if (n !== null) out[field] = n;
					}
					const index = int(args.element_index);
					if (index !== null) out.element_index = index;
					if (typeof args.direction === "string")
						out.direction = args.direction;
					const pages = int(args.pages);
					if (pages !== null) out.pages = pages;
					return out;
				}
				case "computer_type": {
					const typed = typeof args.text === "string" ? args.text : "";
					if (!typed || typed.length > COMPUTER_LIMITS.typeChars)
						return `Text must be 1 to ${COMPUTER_LIMITS.typeChars} characters.`;
					return { pid: target.pid, text: typed };
				}
				case "computer_key": {
					const key = text(args.key, 60);
					if (!key) return "A key is required.";
					const modifiers = Array.isArray(args.modifiers)
						? args.modifiers
								.filter((entry) => typeof entry === "string")
								.slice(0, 4)
						: [];
					// Never the system-wide mode: the key goes to this app only.
					return { pid: target.pid, key, modifiers };
				}
				case "computer_set_value": {
					const index = int(args.element_index);
					if (index === null) return "element_index is required.";
					return {
						pid: target.pid,
						element_index: index,
						value: text(args.value, COMPUTER_LIMITS.typeChars),
					};
				}
				default:
					return "Unknown tool.";
			}
		})();
		if (typeof helperArgs === "string") return fail(helperArgs);
		if (
			spec.kind === "action" &&
			target.pid <= 0 &&
			call.tool !== "computer_launch_app"
		)
			return fail(
				`${target.name} is not running. Call computer_launch_app first.`,
			);

		let result: McpToolResult;
		try {
			result = await helper.call(spec.helper, helperArgs, signal);
		} catch (error) {
			audit(chatId, target.name, call.tool, "failed");
			return fail((error as Error).message);
		}
		audit(chatId, target.name, call.tool, "allowed");
		// What reaches the model.
		if (call.tool === "computer_get_app_state") {
			const state = result.structuredContent as {
				text?: string;
				selected_text?: string;
			};
			const shot = image(result);
			return {
				ok: true,
				result: {
					app: target.name,
					text: redactedAppText(
						text(state?.text, 200_000),
						COMPUTER_LIMITS.stateChars,
					),
					...(state?.selected_text
						? { selectedText: text(state.selected_text, 2_000) }
						: {}),
					...(shot && shot.length * 0.75 <= COMPUTER_LIMITS.screenshotBytes
						? { screenshotBase64: shot }
						: {}),
				},
			};
		}
		if (call.tool === "computer_screenshot") {
			const shot = image(result);
			if (!shot) return fail("The screenshot came back empty.");
			if (shot.length * 0.75 > COMPUTER_LIMITS.screenshotBytes)
				return fail("The window is too large to send as an image.");
			return { ok: true, result: { base64: shot } };
		}
		return { ok: true, result: { ok: true } };
	}

	return {
		beginTurn(chatId: string, turnId: string, origin: TurnOrigin) {
			const value = chat(chatId);
			value.turn = { turnId, origin, calls: 0, actions: 0 };
			publish(chatId);
		},
		endTurn(chatId: string, turnId: string) {
			const value = chats.get(chatId);
			if (!value || value.turn?.turnId !== turnId) return;
			value.turn = null;
			value.abort?.abort();
			value.abort = null;
			approvals.forgetTurn(chatId, turnId);
			publish(chatId);
		},
		/** Who holds the computer in a chat now: a page that opened after the last push asks. */
		banner(chatId: string): ComputerBanner {
			return bannerOf(chats.get(chatId));
		},
		/** The person pressed Stop: the call in flight ends, and calls fail until Hand back. */
		stop(chatId: string) {
			const value = chat(chatId);
			value.userControl = true;
			value.abort?.abort();
			publish(chatId);
		},
		handBack(chatId: string) {
			const value = chat(chatId);
			value.userControl = false;
			publish(chatId);
		},
		forgetChat(chatId: string) {
			const value = chats.get(chatId);
			value?.abort?.abort();
			chats.delete(chatId);
			approvals.forgetChat(chatId);
		},
		/** What the rules say about an app now (tests and Settings; a call asks the same). */
		verdictFor: (
			chatId: string,
			turnId: string,
			origin: TurnOrigin,
			app: AppRef,
		) => approvals.verdict(chatId, turnId, origin, app),
		alwaysAllowed: () => approvals.alwaysAllowed(),
		revokeAlways: (appKey: string) => approvals.revokeAlways(appKey),
		async call(
			chatId: string,
			turnId: string,
			call: ComputerCall,
		): Promise<ComputerAnswer> {
			if (!host.enabled())
				return fail(
					"Computer use is off. Ask the person to turn it on in Settings.",
				);
			if (!(call.tool in COMPUTER_TOOLS)) return fail("Unknown computer tool.");
			const value = chat(chatId);
			const turn = value.turn;
			if (!turn || turn.turnId !== turnId)
				return fail("Computer use is only available while a turn is running.");
			if (value.userControl)
				return fail(
					"The person took control of the computer. Do not use it until they hand it back.",
				);
			turn.calls += 1;
			if (turn.calls > COMPUTER_LIMITS.callsPerTurn)
				return fail("This turn used all its computer calls.");
			const acting = COMPUTER_TOOLS[call.tool].kind === "action";
			if (acting) {
				turn.actions += 1;
				if (turn.actions > COMPUTER_LIMITS.actionsPerTurn)
					return fail("This turn used all its computer actions.");
			}
			const next = value.queue.then(async () => {
				if (value.userControl)
					return fail(
						"The person took control of the computer. Do not use it until they hand it back.",
					);
				const controller = new AbortController();
				value.abort = controller;
				value.calling += 1;
				publish(chatId);
				const timer = setTimeout(
					() => controller.abort(new Error("timeout")),
					COMPUTER_LIMITS.callTimeoutMs,
				);
				timer.unref?.();
				try {
					const answer = await Promise.race([
						run(chatId, turn, call, controller.signal),
						new Promise<ComputerAnswer>((resolve) =>
							controller.signal.addEventListener(
								"abort",
								() =>
									resolve(
										fail(
											value.userControl
												? "The person stopped the agent's use of the computer."
												: "The computer took too long to answer.",
										),
									),
								{ once: true },
							),
						),
					]);
					return answer;
				} catch (error) {
					return fail((error as Error).message);
				} finally {
					clearTimeout(timer);
					if (value.abort === controller) value.abort = null;
					value.calling = Math.max(0, value.calling - 1);
					publish(chatId);
				}
			});
			value.queue = next.catch(() => undefined);
			return next;
		},
	};
}

export type ComputerService = ReturnType<typeof createComputerService>;
