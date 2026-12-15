import { describe, expect, it } from "vitest";
import type { ApprovalChoice } from "../../../../src/domain/computer-policy.ts";
import {
	COMPUTER_LIMITS,
	type ComputerAuditEntry,
	type ComputerBanner,
} from "../../../../src/domain/local-computer.ts";
import type { McpToolResult } from "./mcp-client.ts";
import {
	type ApprovalRequest,
	type ComputerHost,
	createComputerService,
} from "./service.ts";

const APPS = [
	{ displayName: "Notes", id: "com.apple.Notes", isRunning: true, pid: 10 },
	{ displayName: "Mail", id: "com.apple.mail", isRunning: false, pid: 0 },
	{
		displayName: "Keychain Access",
		id: "com.apple.keychainaccess",
		isRunning: true,
		pid: 20,
	},
	{
		displayName: "Terminal",
		id: "com.apple.Terminal",
		isRunning: true,
		pid: 30,
	},
	{
		displayName: "1Password",
		id: "com.1password.1password",
		isRunning: true,
		pid: 40,
	},
];
const WINDOWS = [
	{
		id: 7,
		pid: 10,
		app: "Notes",
		bundle_id: "com.apple.Notes",
		title: "Shopping",
		bounds: {},
	},
	{
		id: 8,
		pid: 20,
		app: "Keychain Access",
		bundle_id: "com.apple.keychainaccess",
		title: "Keychain",
		bounds: {},
	},
];

type Setup = {
	answers?: ApprovalChoice[];
	enabled?: boolean;
	slow?: boolean;
	/** The person has not answered the dialog yet: `answer` answers it. */
	hold?: boolean;
};

function setup(options: Setup = {}) {
	const calls: { tool: string; args: Record<string, unknown> }[] = [];
	const asked: ApprovalRequest[] = [];
	const audit: ComputerAuditEntry[] = [];
	const banners: ComputerBanner[] = [];
	const answers = [...(options.answers ?? [])];
	let release: (() => void) | null = null;
	let answerNow: ((choice: ApprovalChoice) => void) | null = null;
	let askSignal: AbortSignal | undefined;
	const host: ComputerHost = {
		enabled: () => options.enabled !== false,
		async helper() {
			return {
				async call(tool, args, signal) {
					calls.push({ tool, args });
					if (options.slow && tool !== "list_apps" && tool !== "list_windows")
						await new Promise<void>((resolve, reject) => {
							release = resolve;
							signal.addEventListener("abort", () =>
								reject(new Error("aborted")),
							);
						});
					if (tool === "list_apps")
						return {
							content: [],
							structuredContent: { apps: APPS, total: APPS.length },
						} as McpToolResult;
					if (tool === "list_windows")
						return {
							content: [],
							structuredContent: { windows: WINDOWS },
						} as McpToolResult;
					if (tool === "get_app_state")
						return {
							content: [{ type: "image", data: "QUJD", mimeType: "image/png" }],
							structuredContent: {
								text: '1 AXTextField "Email" Value: "ada"\n2 AXSecureTextField Value: "hunter2" (filled)',
							},
						} as McpToolResult;
					if (tool === "screenshot")
						return {
							content: [{ type: "image", data: "QUJD", mimeType: "image/png" }],
						} as McpToolResult;
					return {
						content: [],
						structuredContent: { ok: true },
					} as McpToolResult;
				},
			};
		},
		async ask(request, signal) {
			asked.push(request);
			askSignal = signal;
			if (options.hold)
				return new Promise<ApprovalChoice>((resolve) => {
					answerNow = resolve;
					signal?.addEventListener("abort", () => resolve("deny"));
				});
			return answers.shift() ?? "deny";
		},
		state: (_chat, banner) => banners.push(banner),
		audit: (entry) => audit.push(entry),
	};
	const service = createComputerService(host);
	service.beginTurn("c1", "t1", "window");
	return {
		service,
		calls,
		asked,
		audit,
		banners,
		release: () => release?.(),
		answer: (choice: ApprovalChoice) => answerNow?.(choice),
		askSignal: () => askSignal,
	};
}

const helperCalls = <T extends { tool: string }>(calls: T[]) =>
	calls.filter((call) => !["list_apps", "list_windows"].includes(call.tool));

describe("computer service", () => {
	it("is off unless the person turned it on", async () => {
		const { service } = setup({ enabled: false });
		const answer = await service.call("c1", "t1", {
			tool: "computer_list_apps",
			args: {},
		});
		expect(answer).toMatchObject({ ok: false });
		expect((answer as { error: string }).error).toContain("turn it on");
	});

	it("only serves a running turn of that chat", async () => {
		const { service } = setup();
		const wrong = await service.call("c1", "other", {
			tool: "computer_list_apps",
			args: {},
		});
		expect(wrong.ok).toBe(false);
		service.endTurn("c1", "t1");
		const after = await service.call("c1", "t1", {
			tool: "computer_list_apps",
			args: {},
		});
		expect(after.ok).toBe(false);
	});

	it("lists apps without asking, and never lists a blocked app", async () => {
		const { service, asked } = setup();
		const answer = await service.call("c1", "t1", {
			tool: "computer_list_apps",
			args: {},
		});
		expect(answer.ok).toBe(true);
		const names = (
			answer as { result: { apps: { name: string }[] } }
		).result.apps.map((app) => app.name);
		expect(names).toEqual(["Notes", "Mail", "Terminal"]);
		expect(asked).toHaveLength(0);
	});

	it("lists windows without those of a blocked app", async () => {
		const { service } = setup();
		const answer = await service.call("c1", "t1", {
			tool: "computer_list_windows",
			args: {},
		});
		const windows = (answer as { result: { windows: { app: string }[] } })
			.result.windows;
		expect(windows.map((window) => window.app)).toEqual(["Notes"]);
	});

	it("asks the first time an app is used, then remembers 'this app for this chat'", async () => {
		const { service, asked, calls, audit } = setup({ answers: ["chat"] });
		const first = await service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "notes" },
		});
		expect(first.ok).toBe(true);
		expect(asked).toHaveLength(1);
		expect(asked[0]).toMatchObject({
			app: { name: "Notes", bundleId: "com.apple.Notes" },
			tier: "normal",
			origin: "window",
		});
		// The helper got the canonical bundle id, not the model's spelling.
		expect(helperCalls(calls)[0]).toEqual({
			tool: "get_app_state",
			args: { app: "com.apple.Notes" },
		});
		await service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		expect(asked).toHaveLength(1);
		expect(audit.map((entry) => entry.outcome)).toEqual(["allowed", "allowed"]);
	});

	it("'allow once' asks again next time; 'deny' refuses with a reason and calls nothing", async () => {
		const { service, asked, calls } = setup({ answers: ["once", "deny"] });
		await service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		const denied = await service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		expect(asked).toHaveLength(2);
		expect(denied.ok).toBe(false);
		expect((denied as { error: string }).error).toContain("did not allow");
		expect(helperCalls(calls)).toHaveLength(1);
	});

	it("refuses a blocked app without asking, even by window id", async () => {
		const { service, asked, calls, audit } = setup({
			answers: ["chat", "chat"],
		});
		const byName = await service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Keychain Access" },
		});
		expect(byName.ok).toBe(false);
		const byWindow = await service.call("c1", "t1", {
			tool: "computer_screenshot",
			args: { window_id: 8 },
		});
		expect(byWindow.ok).toBe(false);
		expect(asked).toHaveLength(0);
		expect(helperCalls(calls)).toHaveLength(0);
		expect(audit.map((entry) => entry.outcome)).toEqual(["blocked", "blocked"]);
	});

	it("asks about a sensitive app every time, as sensitive", async () => {
		const { service, asked } = setup({ answers: ["chat", "once"] });
		await service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Terminal" },
		});
		await service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Terminal" },
		});
		expect(asked.map((request) => request.tier)).toEqual([
			"sensitive",
			"sensitive",
		]);
	});

	it("a turn started elsewhere asks again for an app the window already allowed", async () => {
		const { service, asked } = setup({ answers: ["chat", "once"] });
		await service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		service.endTurn("c1", "t1");
		service.beginTurn("c1", "t2", "remote");
		await service.call("c1", "t2", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		expect(asked).toHaveLength(2);
		expect(asked[1]?.origin).toBe("remote");
	});

	it("a turn started elsewhere that is denied gets a refusal, and nothing it was told carries to the next turn", async () => {
		const { service, asked, calls } = setup({ answers: ["deny", "once"] });
		service.beginTurn("c1", "r1", "remote");
		const refused = await service.call("c1", "r1", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		expect(refused.ok).toBe(false);
		expect(helperCalls(calls)).toHaveLength(0);
		expect(asked[0]?.origin).toBe("remote");
		service.endTurn("c1", "r1");
		// The next remote turn is asked afresh, not refused or allowed by the last.
		service.beginTurn("c1", "r2", "remote");
		await service.call("c1", "r2", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		expect(asked).toHaveLength(2);
	});

	it("never returns the value of a password field to the model", async () => {
		const { service } = setup({ answers: ["once"] });
		const answer = await service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		const state = (
			answer as { result: { text: string; screenshotBase64?: string } }
		).result;
		expect(state.text).toContain("ada");
		expect(state.text).not.toContain("hunter2");
		expect(state.screenshotBase64).toBe("QUJD");
	});

	it("acts only on a running app, with the app's pid, and never system-wide", async () => {
		const { service, calls } = setup({ answers: ["chat", "chat"] });
		const mail = await service.call("c1", "t1", {
			tool: "computer_click",
			args: { app: "Mail", x: 1, y: 2 },
		});
		expect(mail.ok).toBe(false);
		expect((mail as { error: string }).error).toContain("computer_launch_app");
		await service.call("c1", "t1", {
			tool: "computer_key",
			args: { app: "Notes", key: "a", modifiers: ["command"], hid: true },
		});
		const key = helperCalls(calls).at(-1);
		expect(key).toEqual({
			tool: "press_key",
			args: { pid: 10, key: "a", modifiers: ["command"] },
		});
		expect(key?.args).not.toHaveProperty("hid");
	});

	it("limits the text typed in one call", async () => {
		const { service } = setup({ answers: ["chat"] });
		const answer = await service.call("c1", "t1", {
			tool: "computer_type",
			args: { app: "Notes", text: "a".repeat(COMPUTER_LIMITS.typeChars + 1) },
		});
		expect(answer.ok).toBe(false);
	});

	it("caps the calls and the actions of a turn", async () => {
		const { service } = setup({ answers: ["chat"] });
		for (let i = 0; i < COMPUTER_LIMITS.actionsPerTurn; i++)
			await service.call("c1", "t1", {
				tool: "computer_scroll",
				args: { app: "Notes", direction: "down" },
			});
		const over = await service.call("c1", "t1", {
			tool: "computer_scroll",
			args: { app: "Notes", direction: "down" },
		});
		expect(over.ok).toBe(false);
		expect((over as { error: string }).error).toContain("actions");
	});

	it("Stop ends the call in flight and refuses calls until Hand back", async () => {
		const { service, banners } = setup({ answers: ["chat"], slow: true });
		const pending = service.call("c1", "t1", {
			tool: "computer_scroll",
			args: { app: "Notes", direction: "down" },
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		service.stop("c1");
		const stopped = await pending;
		expect(stopped.ok).toBe(false);
		expect((stopped as { error: string }).error).toContain("stopped");
		const later = await service.call("c1", "t1", {
			tool: "computer_list_apps",
			args: {},
		});
		expect((later as { error: string }).error).toContain("took control");
		expect(banners.at(-1)?.userControl).toBe(true);
		service.handBack("c1");
		const again = await service.call("c1", "t1", {
			tool: "computer_list_apps",
			args: {},
		});
		expect(again.ok).toBe(true);
	});

	it("a page that opens mid-turn can ask who holds the computer, so its banner is not missed", async () => {
		const { service } = setup({ answers: ["chat"], slow: true });
		expect(service.banner("other")).toEqual({
			agentActive: false,
			asking: false,
			userControl: false,
			app: null,
		});
		// A turn that has not touched the computer holds nothing.
		expect(service.banner("c1").agentActive).toBe(false);
		const pending = service.call("c1", "t1", {
			tool: "computer_scroll",
			args: { app: "Notes", direction: "down" },
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(service.banner("c1")).toEqual({
			agentActive: true,
			asking: false,
			userControl: false,
			app: "Notes",
		});
		service.stop("c1");
		await pending;
		expect(service.banner("c1").userControl).toBe(true);
		service.endTurn("c1", "t1");
		expect(service.banner("c1").agentActive).toBe(false);
	});

	it("the audit list holds the app, the tool and the time, and nothing that was typed or seen", async () => {
		const { service, audit } = setup({ answers: ["chat"] });
		await service.call("c1", "t1", {
			tool: "computer_type",
			args: { app: "Notes", text: "my secret text" },
		});
		const serialized = JSON.stringify(audit);
		expect(serialized).not.toContain("my secret text");
		expect(audit[0]).toMatchObject({
			chatId: "c1",
			app: "Notes",
			tool: "computer_type",
			outcome: "allowed",
		});
		expect(typeof audit[0]?.at).toBe("number");
	});

	it("shows the banner only while a call is in flight, never for a turn that does not touch the computer", async () => {
		const { service, banners } = setup({ answers: ["chat"] });
		// Turn start: nothing to show.
		expect(banners.every((banner) => !banner.agentActive)).toBe(true);
		await service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		expect(banners).toContainEqual({
			agentActive: true,
			asking: false,
			userControl: false,
			app: "Notes",
		});
		// The call is over: the banner clears while the turn goes on.
		expect(banners.at(-1)?.agentActive).toBe(false);
		service.endTurn("c1", "t1");
		expect(banners.at(-1)?.agentActive).toBe(false);
	});

	it("a listing call does not raise the banner either way it ends, and clears it", async () => {
		const { service, banners } = setup();
		await service.call("c1", "t1", { tool: "computer_list_apps", args: {} });
		expect(banners.at(-1)?.agentActive).toBe(false);
	});

	it("shows the banner with the app name while the person has not answered the dialog", async () => {
		const { service, banners, answer } = setup({ hold: true });
		const pending = service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(service.banner("c1")).toEqual({
			agentActive: true,
			asking: true,
			userControl: false,
			app: "Notes",
		});
		expect(banners.at(-1)?.asking).toBe(true);
		answer("once");
		await pending;
		expect(banners.at(-1)?.asking).toBe(false);
		expect(banners.at(-1)?.agentActive).toBe(false);
	});

	it("Stop during the approval wait ends the call and closes the dialog", async () => {
		const { service, asked, askSignal } = setup({ hold: true });
		const pending = service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(asked).toHaveLength(1);
		service.stop("c1");
		const stopped = await pending;
		expect(stopped.ok).toBe(false);
		expect((stopped as { error: string }).error).toContain("stopped");
		// The dialog was given the call's signal: the app closes it when Stop is pressed.
		expect(askSignal()?.aborted).toBe(true);
		// Nothing was granted: the next call asks again after Hand back.
		service.handBack("c1");
		expect(service.banner("c1").asking).toBe(false);
	});

	it("says plainly when the helper cannot start", async () => {
		const service = createComputerService({
			enabled: () => true,
			helper: () =>
				Promise.reject(
					new Error("The computer helper is not part of this build."),
				),
			ask: async () => "chat",
			state: () => undefined,
			audit: () => undefined,
		});
		service.beginTurn("c1", "t1", "window");
		const answer = await service.call("c1", "t1", {
			tool: "computer_list_apps",
			args: {},
		});
		expect(answer).toEqual({
			ok: false,
			error: "The computer helper is not part of this build.",
		});
	});

	it("'always allow' stops the question for that app in every chat, and the app is listed", async () => {
		const { service, asked } = setup({ answers: ["always"] });
		const state = (chat: string) =>
			service.call(chat, "t1", {
				tool: "computer_get_app_state",
				args: { app: "Notes" },
			});
		service.beginTurn("c2", "t1", "window");
		expect((await state("c1")).ok).toBe(true);
		expect((await state("c2")).ok).toBe(true);
		expect(asked).toHaveLength(1);
		expect(service.alwaysAllowed()).toEqual([
			{ name: "Notes", bundleId: "com.apple.Notes" },
		]);
	});

	it("asks again for a removed always-allowed app", async () => {
		const { service, asked } = setup({ answers: ["always", "deny"] });
		const state = () =>
			service.call("c1", "t1", {
				tool: "computer_get_app_state",
				args: { app: "Notes" },
			});
		await state();
		service.revokeAlways("com.apple.notes");
		expect(service.alwaysAllowed()).toEqual([]);
		expect((await state()).ok).toBe(false);
		expect(asked).toHaveLength(2);
	});

	it("keeps asking every time for a terminal even after 'always'", async () => {
		const { service, asked } = setup({ answers: ["always", "always"] });
		const state = () =>
			service.call("c1", "t1", {
				tool: "computer_get_app_state",
				args: { app: "Terminal" },
			});
		await state();
		await state();
		expect(asked).toHaveLength(2);
		expect(service.alwaysAllowed()).toEqual([]);
	});
});
