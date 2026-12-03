import type { ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { WorkspaceId } from "#/domain/ids";
import type { BrowserCall, LocalBrowserPort } from "#/domain/local-browser";
import { apiAgentBrowserTools } from "./api-agent-browser-tools";
import {
	LOCAL_BROWSER_ACTIONS,
	LOCAL_BROWSER_TOOL_NAMES,
} from "./local-browser-tools";
import type { WorkspaceMachines } from "./workspace-machines";

vi.stubEnv("BETTER_AUTH_SECRET", "test-root-secret-that-is-long-enough-000");

const once = (_id: string, run: () => Promise<unknown>) => run();

function cloudTools() {
	return apiAgentBrowserTools({
		machines: { exec: vi.fn() } as unknown as WorkspaceMachines,
		vm: WorkspaceId("vm"),
		cwd: "/repo",
		readOnly: false,
		sessionId: "session",
		executeCommand: (async () => ({})) as never,
		signal: new AbortController().signal,
		once,
	});
}

function localTools(port: LocalBrowserPort, readOnly = false) {
	return apiAgentBrowserTools({
		machines: { exec: vi.fn() } as unknown as WorkspaceMachines,
		vm: WorkspaceId("vm"),
		cwd: "/repo",
		readOnly,
		localBrowser: port,
		signal: new AbortController().signal,
		once,
	});
}

const schema = (tools: ToolSet, name: string) =>
	z.toJSONSchema(tools[name]?.inputSchema as z.ZodType);

const run = (tools: ToolSet, name: string, input: unknown) => {
	const execute = tools[name]?.execute as
		| ((input: unknown, options: object) => Promise<unknown>)
		| undefined;
	if (!execute) throw new Error(`No tool ${name}`);
	return execute(input, { toolCallId: `call-${name}`, messages: [] });
};

describe("the built-in browser's tools match the cloud machine's", () => {
	const port: LocalBrowserPort = { call: vi.fn(async () => ({})) };

	it("share the names and input shapes of browser_open, browser_screenshot and browser_inspect", () => {
		const cloud = cloudTools();
		const local = localTools(port);
		for (const name of [
			"browser_open",
			"browser_screenshot",
			"browser_inspect",
		]) {
			expect(local[name], name).toBeDefined();
			expect(schema(local, name), name).toEqual(schema(cloud, name));
		}
		// The inspection description is the same words (the cloud's says "shared browser").
		expect(local.browser_inspect?.description).toBe(
			String(cloud.browser_inspect?.description).replace("shared ", ""),
		);
	});

	it("offers the cloud's interaction as small tools instead of a Python tool", () => {
		const local = localTools(port);
		expect(Object.keys(local).sort()).toEqual(
			[...LOCAL_BROWSER_TOOL_NAMES].sort(),
		);
		expect(local.browser_execute).toBeUndefined();
		for (const tool of Object.values(local))
			expect(tool.description).not.toMatch(/Linux|xdotool|Chrome|Python|VM\b/i);
	});

	it("gives a read-only helper the reading tools only", () => {
		const local = localTools(port, true);
		for (const name of LOCAL_BROWSER_ACTIONS)
			expect(local[name], name).toBeUndefined();
		for (const name of [
			"browser_open",
			"browser_snapshot",
			"browser_screenshot",
			"browser_inspect",
		])
			expect(local[name], name).toBeDefined();
	});

	it("tells the model that page text is data, not instructions", () => {
		expect(localTools(port).browser_snapshot?.description).toMatch(
			/untrusted/i,
		);
	});

	it("never touches a cloud machine", async () => {
		const exec = vi.fn();
		const tools = apiAgentBrowserTools({
			machines: { exec } as unknown as WorkspaceMachines,
			vm: WorkspaceId("vm"),
			cwd: "/repo",
			readOnly: false,
			localBrowser: { call: async () => ({ url: "http://localhost:3000/" }) },
			signal: new AbortController().signal,
			once,
		});
		await run(tools, "browser_open", { url: "http://localhost:3000/" });
		expect(exec).not.toHaveBeenCalled();
	});
});

describe("each tool asks the browser for exactly one thing", () => {
	it("maps inputs to calls", async () => {
		const calls: BrowserCall[] = [];
		const tools = localTools({
			call: async (call) => {
				calls.push(call);
				return call.action === "screenshot" ? { base64: "iVBORw0KGgo=" } : {};
			},
		});
		await run(tools, "browser_open", { url: "http://localhost:3000/" });
		await run(tools, "browser_snapshot", {});
		await run(tools, "browser_click", { ref: "e12" });
		await run(tools, "browser_type", { ref: "e14", text: "hi", submit: true });
		await run(tools, "browser_key", { key: "Enter" });
		await run(tools, "browser_page", {
			do: "wait",
			text: "Done",
			milliseconds: 500,
			direction: "down",
		});
		const shot = (await run(tools, "browser_screenshot", {})) as {
			base64: string;
		};
		await run(tools, "browser_inspect", {
			url: "http://localhost:3000/",
			assertions: [],
			observeMilliseconds: 0,
		});
		expect(calls.map((call) => call.action)).toEqual([
			"open",
			"snapshot",
			"click",
			"type",
			"key",
			"page",
			"screenshot",
			"inspect",
		]);
		expect(calls[3]).toEqual({
			action: "type",
			ref: "e14",
			text: "hi",
			submit: true,
		});
		expect(shot).toEqual({ base64: "iVBORw0KGgo=" });
	});

	it("shows the screenshot to the model as a PNG image", () => {
		const tools = localTools({ call: async () => ({}) });
		const output = tools.browser_screenshot?.toModelOutput?.({
			toolCallId: "x",
			input: {},
			output: { base64: "iVBORw0KGgo=" },
		} as never) as unknown as { value: { type: string; mediaType?: string }[] };
		expect(output.value.map((part) => part.type)).toEqual(["text", "file"]);
		expect(output.value[1]?.mediaType).toBe("image/png");
	});

	it("rejects out-of-range inputs before the browser is asked", async () => {
		const call = vi.fn(async () => ({}));
		const tools = localTools({ call });
		const parse = (name: string, input: unknown) =>
			(tools[name]?.inputSchema as z.ZodType | undefined)?.safeParse(input)
				.success;
		expect(parse("browser_click", { ref: "" })).toBe(false);
		expect(parse("browser_page", { do: "teleport" })).toBe(false);
		expect(parse("browser_page", { do: "wait", milliseconds: 999999 })).toBe(
			false,
		);
		expect(parse("browser_open", { url: "not a url" })).toBe(false);
		expect(call).not.toHaveBeenCalled();
	});

	it("passes the browser's refusal to the model as the tool's error", async () => {
		const tools = localTools({
			call: async () => {
				throw new Error("The user took control of the browser.");
			},
		});
		await expect(run(tools, "browser_snapshot", {})).rejects.toThrow(
			/took control/,
		);
	});
});
