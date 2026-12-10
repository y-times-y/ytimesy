import { tool } from "ai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BROWSER_ACTION_TOOLS, BROWSER_READ_TOOLS } from "#/domain/local-browser";
import { yTools } from "./y-tools";

const stub = () =>
	tool({
		description: "x",
		inputSchema: z.object({}),
		execute: async () => "",
	});

describe("yTools", () => {
	it("drops every working tool and keeps Y's own", () => {
		const kept = yTools({
			bash: stub(),
			read: stub(),
			edit: stub(),
			write: stub(),
			run_code: stub(),
			web_fetch: stub(),
			agent: stub(),
			agent_send: stub(),
			ask_user: stub(),
			request_project_secret: stub(),
		});
		expect(Object.keys(kept).sort()).toEqual([
			"agent",
			"agent_send",
			"ask_user",
			"request_project_secret",
		]);
	});

	it("has no browser tool, whether the page tools are the cloud's or this computer's: only its builders drive a page", () => {
		const browser = Object.fromEntries(
			[
				"browser_open",
				"browser_screenshot",
				"browser_inspect",
				...BROWSER_READ_TOOLS,
				...BROWSER_ACTION_TOOLS,
			].map((name) => [name, stub()]),
		);
		expect(Object.keys(yTools({ ...browser, agent: stub() }))).toEqual([
			"agent",
		]);
	});
});
