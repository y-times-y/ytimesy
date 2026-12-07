import { describe, expect, it } from "vitest";
import { applyApiProgress } from "#/domain/api-progress";
import { canvasTools } from "../services/canvas-tool";
import { savedLocalCanvasRevision } from "./device-turn-ports";

/**
 * A canvas in a chat on a computer: the server keeps no canvas of it, so the
 * tool numbers a title's next revision from this computer's own copy.
 */
const CHAT = "22222222-2222-4222-8222-222222222222";
const session = { turn: { session_id: CHAT } } as never;
const saved = (title: string, revision: number) => ({
	kind: "canvas",
	id: `c-${title}-${revision}`,
	title,
	revision,
	html: "<p>x</p>",
});

describe("savedLocalCanvasRevision", () => {
	it("is the highest revision of that title the local copy holds, and 0 for a new one", async () => {
		const asked: string[] = [];
		const read = savedLocalCanvasRevision(
			{
				items: (chatId) => {
					asked.push(chatId);
					return [
						{ position: 0, item: { kind: "userMessage", id: "u", text: "hi" } },
						{ position: 1, item: saved("Sales chart", 1) },
						{ position: 2, item: saved("Sales chart", 2) },
						{ position: 3, item: saved("Other", 5) },
					];
				},
			},
			session,
		);
		expect(await read("Sales chart")).toBe(2);
		expect(await read("Brand new")).toBe(0);
		expect(asked[0]).toBe(CHAT);
	});

	it("answers 0 when the store cannot answer, so the turn goes on", async () => {
		const read = savedLocalCanvasRevision(
			{
				items: () => {
					throw new Error("store closed");
				},
			},
			session,
		);
		expect(await read("Sales chart")).toBe(0);
	});

	it("gives the canvas tool revision 3 in a later turn, and the chat's item carries it", async () => {
		const read = savedLocalCanvasRevision(
			{
				items: () => [
					{ position: 0, item: saved("Sales chart", 1) },
					{ position: 1, item: saved("Sales chart", 2) },
				],
			},
			session,
		);
		// This turn holds no items yet: only the local copy knows revisions 1 and 2.
		const tools = canvasTools({
			items: () => [],
			workspace: async () => {
				throw new Error("unused");
			},
			savedRevision: read,
		});
		const run = tools.canvas?.execute as (input: unknown) => Promise<{
			revision: number;
			html: string;
		}>;
		const shown = await run({
			title: "Sales  chart",
			html: "<!doctype html><p>v3</p>",
		});
		expect(shown.revision).toBe(3);
		const items = applyApiProgress([], "turn-3", {
			type: "tool-result",
			id: "call-1",
			name: "canvas",
			output: shown,
		});
		expect(items).toMatchObject([
			{
				kind: "canvas",
				title: "Sales chart",
				revision: 3,
				html: "<!doctype html><p>v3</p>",
			},
		]);
	});

	it("self-checks the page and tells the model what it found, without putting it in the chat", async () => {
		const tools = canvasTools({
			items: () => [],
			workspace: async () => {
				throw new Error("unused");
			},
		});
		const tool = tools.canvas as unknown as {
			execute: (input: unknown) => Promise<{ problems?: string[] }>;
			toModelOutput: (input: { output: unknown }) => { value: string };
		};
		const shown = await tool.execute({
			title: "Broken",
			html: "<!doctype html><script>var = ;</script><img src='https://x.test/a.png'>",
		});
		expect(shown.problems?.length).toBe(2);
		expect(tool.toModelOutput({ output: shown }).value).toContain(
			"Self-check found problems",
		);
		const items = applyApiProgress([], "t", {
			type: "tool-result",
			id: "c",
			name: "canvas",
			output: shown,
		});
		expect(JSON.stringify(items)).not.toContain("problems");
		// Too large is refused with the limit, before anything is shown.
		await expect(
			tool.execute({ title: "Big", html: "x".repeat(600_000) }),
		).rejects.toThrow(/at most 500,000/);
	});
});
