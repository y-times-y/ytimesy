import { describe, expect, it } from "vitest";
import { pastedImages } from "./pasted-images";

const png = () =>
	new File([new Uint8Array([1, 2, 3])], "image.png", { type: "image/png" });

function clipboard(options: {
	text?: string;
	files?: File[];
	viaItems?: boolean;
}) {
	const files = options.files ?? [];
	return {
		getData: (format: string) =>
			format === "text/plain" ? (options.text ?? "") : "",
		items:
			options.viaItems === false
				? []
				: files.map((file) => ({
						kind: "file",
						type: file.type,
						getAsFile: () => file,
					})),
		files,
	};
}

describe("pastedImages", () => {
	it("attaches an image-only clipboard with a timed name", () => {
		const result = pastedImages(clipboard({ files: [png()] }), 1234);
		expect(result.kind).toBe("attach");
		if (result.kind === "attach") {
			expect(result.files.map((file) => file.name)).toEqual([
				"pasted-image-1234.png",
			]);
			expect(result.files[0]?.type).toBe("image/png");
		}
	});
	it("leaves text alone when the clipboard has text and an image", () => {
		expect(pastedImages(clipboard({ text: "a1", files: [png()] })).kind).toBe(
			"none",
		);
	});
	it("reads files when items are empty", () => {
		expect(
			pastedImages(clipboard({ files: [png()], viaItems: false })).kind,
		).toBe("attach");
	});
	it("attaches several images with distinct names", () => {
		const result = pastedImages(clipboard({ files: [png(), png()] }), 5);
		expect(result.kind === "attach" && result.files.map((f) => f.name)).toEqual(
			["pasted-image-5-1.png", "pasted-image-5-2.png"],
		);
	});
	it("ignores non-image files and plain clipboards", () => {
		const pdf = new File(["x"], "a.pdf", { type: "application/pdf" });
		expect(pastedImages(clipboard({ files: [pdf] })).kind).toBe("none");
		expect(pastedImages(clipboard({})).kind).toBe("none");
	});
	it("explains an unsupported image type calmly", () => {
		const bmp = new File(["x"], "a.bmp", { type: "image/bmp" });
		expect(pastedImages(clipboard({ files: [bmp] })).kind).toBe("unsupported");
	});
	it("keeps an oversize image so the shared limit message applies", async () => {
		const { attachmentLimitError } = await import("./attachment-encoding");
		const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "x.png", {
			type: "image/png",
		});
		const result = pastedImages(clipboard({ files: [big] }), 9);
		expect(result.kind === "attach" && attachmentLimitError(result.files)).toBe(
			"pasted-image-9.png is larger than 10 MB.",
		);
	});
});
