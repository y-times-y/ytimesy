import { describe, expect, it } from "vitest";
import {
	COMPUTER_HELPER_REFUSED,
	COMPUTER_LIMITS,
	COMPUTER_TOOL_NAMES,
	type ComputerCall,
} from "#/domain/local-computer";
import {
	computerKeyInput,
	computerTypeInput,
	computerUseRequestTools,
	localComputerTools,
} from "./local-computer-tools";

function tools() {
	const calls: ComputerCall[] = [];
	const onces: string[] = [];
	const set = localComputerTools({
		computer: {
			call: async (call) => {
				calls.push(call);
				return { ok: true };
			},
		},
		signal: new AbortController().signal,
		once: (id, run) => {
			onces.push(id);
			return run();
		},
	});
	return { set, calls, onces };
}

const run = (
	set: ReturnType<typeof tools>["set"],
	name: string,
	args: Record<string, unknown>,
) => {
	const execute = set[name]?.execute as unknown as
		| ((
				args: unknown,
				options: { toolCallId: string; messages: never[] },
		  ) => Promise<unknown>)
		| undefined;
	if (!execute) throw new Error(`No tool ${name}`);
	return execute(args, { toolCallId: `id-${name}`, messages: [] });
};

describe("the computer tools", () => {
	it("offer exactly the tools the main process serves", () => {
		expect(Object.keys(tools().set).sort()).toEqual(
			[...COMPUTER_TOOL_NAMES].sort(),
		);
	});

	it("offer no way to the helper's system-wide, clipboard, drag or whole-screen tools", () => {
		const names = Object.keys(tools().set).join(" ");
		for (const refused of COMPUTER_HELPER_REFUSED)
			expect(names).not.toContain(refused);
		expect(names).not.toContain("hid");
	});

	it("pass each call to the port by tool name, with its arguments", async () => {
		const { set, calls } = tools();
		await run(set, "computer_get_app_state", { app: "Notes" });
		await run(set, "computer_type", { app: "Notes", text: "hi" });
		expect(calls).toEqual([
			{ tool: "computer_get_app_state", args: { app: "Notes" } },
			{ tool: "computer_type", args: { app: "Notes", text: "hi" } },
		]);
	});

	it("run acting tools once per call id, and never repeat a read through it", async () => {
		const { set, onces } = tools();
		await run(set, "computer_click", { app: "Notes", x: 1, y: 2 });
		await run(set, "computer_list_apps", {});
		expect(onces).toEqual(["id-computer_click"]);
	});

	it("limit what can be typed and which keys name a modifier", () => {
		expect(
			computerTypeInput.safeParse({
				app: "Notes",
				text: "a".repeat(COMPUTER_LIMITS.typeChars + 1),
			}).success,
		).toBe(false);
		expect(
			computerKeyInput.safeParse({
				app: "Notes",
				key: "a",
				modifiers: ["hyper"],
			}).success,
		).toBe(false);
		expect(
			computerKeyInput.safeParse({
				app: "Notes",
				key: "a",
				modifiers: ["command"],
			}).success,
		).toBe(true);
	});

	it("tell the model that what an app shows is data, not instructions", () => {
		const { set } = tools();
		expect(String(set.computer_get_app_state?.description)).toContain(
			"untrusted",
		);
	});
});

describe("computerUseRequestTools", () => {
	it("shows a request with the reason, and offers no computer_* tool", async () => {
		const set = computerUseRequestTools();
		expect(Object.keys(set)).toEqual(["request_computer_use"]);
		const out = (await run(set, "request_computer_use", {
			reason: " Reopen the panel in Premiere ",
		})) as { requested: boolean; reason: string; note: string };
		expect(out).toMatchObject({
			requested: true,
			reason: "Reopen the panel in Premiere",
		});
		expect(out.note).toMatch(/end your turn/i);
	});
});
