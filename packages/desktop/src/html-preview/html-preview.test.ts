import { describe, expect, it } from "vitest";
import { createHtmlPreview, type PreviewPage } from "./html-preview.ts";

function fakePage(
	options: {
		height?: number;
		errors?: string[];
		image?: string | null;
		failCapture?: boolean;
	} = {},
) {
	const seen: {
		document?: string;
		width?: number;
		closed: boolean;
		captured?: number;
	} = { closed: false };
	const page: PreviewPage = {
		load: async (document, width) => {
			seen.document = document;
			seen.width = width;
		},
		consoleErrors: () => options.errors ?? [],
		contentHeight: async () => options.height ?? 300,
		capture: async (height) => {
			seen.captured = height;
			if (options.failCapture) throw new Error("no picture");
			return options.image === undefined ? "UE5H" : options.image;
		},
		close: () => {
			seen.closed = true;
		},
	};
	return { page, seen };
}

describe("html preview", () => {
	it("draws the framed document at the width and mode, and reports height, picture and errors", async () => {
		const { page, seen } = fakePage({
			height: 412.3,
			errors: ["Uncaught ReferenceError: x is not defined"],
		});
		const preview = createHtmlPreview(() => page);
		const result = await preview({
			html: "<p>hello</p>",
			mode: "light",
			width: 360,
		});
		expect(seen.width).toBe(360);
		expect(seen.document).toContain("<p>hello</p>");
		expect(seen.document).toContain("--yt-bg:#ffffff");
		expect(seen.document).toContain("connect-src 'none'");
		expect(result).toEqual({
			height: 413,
			image: "UE5H",
			mediaType: "image/png",
			consoleErrors: ["Uncaught ReferenceError: x is not defined"],
		});
		expect(seen.captured).toBe(413);
		expect(seen.closed).toBe(true);
	});

	it("clamps a very tall or tiny page to 80..2000 and still draws it", async () => {
		expect(
			(
				await createHtmlPreview(() => fakePage({ height: 9000 }).page)({
					html: "x",
					mode: "dark",
					width: 720,
				})
			).height,
		).toBe(2000);
		expect(
			(
				await createHtmlPreview(() => fakePage({ height: 4 }).page)({
					html: "x",
					mode: "dark",
					width: 720,
				})
			).height,
		).toBe(80);
	});

	it("keeps the measured height when the picture fails", async () => {
		const { page, seen } = fakePage({ failCapture: true });
		const result = await createHtmlPreview(() => page)({
			html: "x",
			mode: "dark",
			width: 720,
		});
		expect(result.image).toBeNull();
		expect(result.height).toBe(300);
		expect(seen.closed).toBe(true);
	});

	it("cuts and limits the console messages", async () => {
		const many = Array.from(
			{ length: 20 },
			(_, i) => `error ${i}\n${"x".repeat(500)}`,
		);
		const result = await createHtmlPreview(
			() => fakePage({ errors: many }).page,
		)({ html: "x", mode: "dark", width: 720 });
		expect(result.consoleErrors).toHaveLength(8);
		expect(result.consoleErrors[0]?.length).toBeLessThanOrEqual(300);
		expect(result.consoleErrors[0]).not.toContain("\n");
	});

	it("closes the window even when loading throws", async () => {
		const { page, seen } = fakePage();
		page.load = async () => {
			throw new Error("boom");
		};
		await expect(
			createHtmlPreview(() => page)({ html: "x", mode: "dark", width: 720 }),
		).rejects.toThrow("boom");
		expect(seen.closed).toBe(true);
	});
});
