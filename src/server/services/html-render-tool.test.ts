import { describe, expect, it } from "vitest";
import {
	HTML_PREVIEW_TOOL,
	HTML_RENDER_LIMIT,
	HTML_RENDER_TOOL,
	type HtmlPreviewPort,
} from "#/domain/html-render";
import { htmlRenderTools } from "./html-render-tool";

type Run = (input: unknown) => Promise<unknown>;
const run = (tools: ReturnType<typeof htmlRenderTools>, name: string) =>
	(tools[name] as unknown as { execute: Run }).execute;
const modelOutput = (
	tools: ReturnType<typeof htmlRenderTools>,
	name: string,
	output: unknown,
) =>
	(
		tools[name] as unknown as {
			toModelOutput: (input: { output: unknown }) => {
				type: string;
				value: unknown;
			};
		}
	).toModelOutput({ output });

const drawn: HtmlPreviewPort = async ({ mode, width }) => ({
	height: mode === "light" ? 500 : 412,
	image: "UE5H",
	mediaType: "image/png",
	consoleErrors: width < 400 ? ["narrow warning"] : [],
});

describe("the two tools", () => {
	it("offers a preview and a render, each with the guides in its description", () => {
		const tools = htmlRenderTools({});
		expect(Object.keys(tools).sort()).toEqual(
			[HTML_PREVIEW_TOOL, HTML_RENDER_TOOL].sort(),
		);
		for (const name of [HTML_PREVIEW_TOOL, HTML_RENDER_TOOL])
			expect(tools[name]?.description).toMatch(/--yt-bg[\s\S]*no outer card/);
	});

	it("validates the input shapes", () => {
		const tools = htmlRenderTools({});
		const schema = (name: string) =>
			(
				tools[name] as unknown as {
					inputSchema: { safeParse: (v: unknown) => { success: boolean } };
				}
			).inputSchema;
		expect(
			schema(HTML_PREVIEW_TOOL).safeParse({ html: "<p>a</p>" }).success,
		).toBe(true);
		expect(
			schema(HTML_PREVIEW_TOOL).safeParse({ html: "<p>a</p>", mode: "sepia" })
				.success,
		).toBe(false);
		expect(schema(HTML_PREVIEW_TOOL).safeParse({}).success).toBe(false);
		expect(
			schema(HTML_RENDER_TOOL).safeParse({ html: "<p>a</p>", height: 300 })
				.success,
		).toBe(true);
		expect(
			schema(HTML_RENDER_TOOL).safeParse({ html: "<p>a</p>", height: "tall" })
				.success,
		).toBe(false);
	});
});

describe("html_preview", () => {
	it("draws where the app can: height, console errors and the picture for the model", async () => {
		const tools = htmlRenderTools({ preview: drawn });
		const result = (await run(
			tools,
			HTML_PREVIEW_TOOL,
		)({ html: "<p>a</p>", width: "narrow" })) as Record<string, unknown>;
		expect(result).toMatchObject({
			drawn: true,
			width: 360,
			height: 412,
			consoleErrors: ["narrow warning"],
			base64: "UE5H",
		});
		const output = modelOutput(tools, HTML_PREVIEW_TOOL, result) as {
			type: string;
			value: { type: string }[];
		};
		expect(output.type).toBe("content");
		expect(output.value.map((part) => part.type)).toEqual(["text", "file"]);
	});

	it("reports a page's console error to the model in words", async () => {
		const tools = htmlRenderTools({
			preview: async () => ({
				height: 200,
				image: null,
				mediaType: "image/png",
				consoleErrors: ["Uncaught ReferenceError: boom is not defined"],
			}),
		});
		const result = await run(
			tools,
			HTML_PREVIEW_TOOL,
		)({ html: "<script>boom()</script>" });
		const text = JSON.stringify(modelOutput(tools, HTML_PREVIEW_TOOL, result));
		expect(text).toContain("boom is not defined");
	});

	it("without a window says it only checked, and still reports structure problems", async () => {
		const tools = htmlRenderTools({});
		const result = (await run(
			tools,
			HTML_PREVIEW_TOOL,
		)({ html: "<div><svg><p>x</p></div>" })) as {
			drawn: boolean;
			height: number | null;
			problems: string[];
			base64?: string;
		};
		expect(result.drawn).toBe(false);
		expect(result.height).toBeNull();
		expect(result.base64).toBeUndefined();
		expect(result.problems.join(" ")).toMatch(/svg/);
		const output = modelOutput(tools, HTML_PREVIEW_TOOL, result) as {
			value: { type: string; text?: string }[];
		};
		expect(output.value).toHaveLength(1);
		expect(output.value[0]?.text).toContain("no way to draw the page");
	});

	it("falls back to the checks when the window fails", async () => {
		const tools = htmlRenderTools({
			preview: async () => {
				throw new Error("no window");
			},
		});
		const result = (await run(
			tools,
			HTML_PREVIEW_TOOL,
		)({ html: "<p>a</p>" })) as { drawn: boolean };
		expect(result.drawn).toBe(false);
	});

	it("refuses a page the frame could not run, with the reason", async () => {
		const tools = htmlRenderTools({ preview: drawn });
		await expect(
			run(
				tools,
				HTML_PREVIEW_TOOL,
			)({ html: '<script src="https://cdn.x/y.js"></script>' }),
		).rejects.toThrow(/offline/);
	});
});

describe("html_render", () => {
	it("returns the page, its title and the height it was given", async () => {
		const tools = htmlRenderTools({});
		const result = await run(
			tools,
			HTML_RENDER_TOOL,
		)({ html: "<p>a</p>", title: "  Sales  ", height: 412.4 });
		expect(result).toEqual({
			shown: true,
			inline: true,
			title: "Sales",
			html: "<p>a</p>",
			height: 413,
		});
	});

	it("uses the height its preview measured when none is given", async () => {
		const tools = htmlRenderTools({ preview: drawn });
		await run(tools, HTML_PREVIEW_TOOL)({ html: "<p>same</p>" });
		const same = (await run(
			tools,
			HTML_RENDER_TOOL,
		)({ html: "<p>same</p>" })) as { height: number };
		const other = (await run(
			tools,
			HTML_RENDER_TOOL,
		)({ html: "<p>other</p>" })) as { height: number };
		expect(same.height).toBe(412);
		expect(other.height).toBe(360);
	});

	it("refuses an oversized page and a script network page with a clear message", async () => {
		const tools = htmlRenderTools({});
		await expect(
			run(tools, HTML_RENDER_TOOL)({ html: "a".repeat(HTML_RENDER_LIMIT + 1) }),
		).rejects.toThrow(/limit is 524,288 \(512 KB\)/);
		await expect(
			run(
				tools,
				HTML_RENDER_TOOL,
			)({ html: "<script>fetch('https://x')</script>" }),
		).rejects.toThrow(/no network/);
	});

	it("tells the model only a short confirmation, never the page", async () => {
		const tools = htmlRenderTools({});
		const result = await run(
			tools,
			HTML_RENDER_TOOL,
		)({ html: `<p>${"x".repeat(5000)}</p>`, height: 300 });
		const output = modelOutput(tools, HTML_RENDER_TOOL, result) as {
			value: string;
		};
		expect(output.value.length).toBeLessThan(300);
		expect(output.value).not.toContain("xxxxx");
	});
});
