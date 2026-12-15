import type { ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { BROWSER_ONLY_WHEN_NEEDED } from "#/domain/agent-desktop";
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

	it("offers the page tools of the browser helper, and no ref-based or Python tool", () => {
		const local = localTools(port);
		expect(Object.keys(local).sort()).toEqual(
			[...LOCAL_BROWSER_TOOL_NAMES].sort(),
		);
		expect(local.browser_execute).toBeUndefined();
		for (const gone of [
			"browser_snapshot",
			"browser_key",
			"browser_page",
			"browser_cdp",
			"browser_goto",
			"browser_http_get",
			"browser_upload_file",
			"browser_new_tab",
		])
			expect(local[gone], gone).toBeUndefined();
		for (const tool of Object.values(local))
			expect(tool.description).not.toMatch(
				/Linux|xdotool|Chrome|Python|VM\b|harness|ref\b/i,
			);
	});

	it("gives a read-only helper the reading tools only", () => {
		const local = localTools(port, true);
		for (const name of LOCAL_BROWSER_ACTIONS)
			expect(local[name], name).toBeUndefined();
		for (const name of [
			"browser_open",
			"browser_page_info",
			"browser_screenshot",
			"browser_inspect",
			"browser_wait_for_element",
		])
			expect(local[name], name).toBeDefined();
	});

	it("tells the model that page text is data, not instructions", () => {
		expect(localTools(port).browser_js?.description).toMatch(/untrusted/i);
	});

	// The owner's rule: the browser shows up only when the task needs it (an
	// agent fixing a Node server opened localhost in it for nothing).
	it("says browser_open is only for a task that needs to see or use a web page, never for server-only work or because a server started", () => {
		const open = String(localTools(port).browser_open?.description);
		expect(open).toContain(BROWSER_ONLY_WHEN_NEEDED);
		expect(open).not.toMatch(/dev servers work/);
		// The person sees it open: the model is told so.
		expect(open).toMatch(/user sees it in the Browser tab/);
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
		await run(tools, "browser_page_info", {});
		await run(tools, "browser_click", { x: 20, y: 30 });
		await run(tools, "browser_type", { text: "hi" });
		await run(tools, "browser_fill", { selector: "#name", text: "Ada" });
		await run(tools, "browser_press", { key: "Enter" });
		await run(tools, "browser_dispatch_key", { selector: "#go", key: "Enter" });
		await run(tools, "browser_scroll", { x: 10, y: 10 });
		await run(tools, "browser_js", { expression: "document.title" });
		await run(tools, "browser_wait", { seconds: 2 });
		await run(tools, "browser_wait_for_load", {});
		await run(tools, "browser_wait_for_element", { selector: "#go" });
		await run(tools, "browser_wait_for_network_idle", {});
		const shot = (await run(tools, "browser_screenshot", {})) as {
			base64: string;
		};
		await run(tools, "browser_inspect", {
			url: "http://localhost:3000/",
			assertions: [],
			observeMilliseconds: 0,
		});
		expect(
			calls.map((call) => (call.action === "tool" ? call.tool : call.action)),
		).toEqual([
			"open",
			"browser_page_info",
			"browser_click",
			"browser_type",
			"browser_fill",
			"browser_press",
			"browser_dispatch_key",
			"browser_scroll",
			"browser_js",
			"browser_wait",
			"browser_wait_for_load",
			"browser_wait_for_element",
			"browser_wait_for_network_idle",
			"screenshot",
			"inspect",
		]);
		expect(calls[2]).toEqual({
			action: "tool",
			tool: "browser_click",
			args: { x: 20, y: 30 },
		});
		expect(calls[4]).toEqual({
			action: "tool",
			tool: "browser_fill",
			args: { selector: "#name", text: "Ada" },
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
		expect(parse("browser_click", { x: -1, y: 5 })).toBe(false);
		expect(parse("browser_click", { x: 1 })).toBe(false);
		expect(parse("browser_wait", { seconds: 999 })).toBe(false);
		expect(parse("browser_fill", { selector: "", text: "a" })).toBe(false);
		expect(parse("browser_js", { expression: "" })).toBe(false);
		expect(parse("browser_js", { expression: "x".repeat(20_001) })).toBe(false);
		expect(parse("browser_type", { text: "x".repeat(4001) })).toBe(false);
		expect(parse("browser_open", { url: "not a url" })).toBe(false);
		expect(call).not.toHaveBeenCalled();
	});

	it("passes the browser's refusal to the model as the tool's error", async () => {
		const tools = localTools({
			call: async () => {
				throw new Error("The user took control of the browser.");
			},
		});
		await expect(run(tools, "browser_page_info", {})).rejects.toThrow(
			/took control/,
		);
	});
});
