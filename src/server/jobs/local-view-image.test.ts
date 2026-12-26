import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { localViewImageTools, VIEW_IMAGE_LIMIT } from "./local-view-image";

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);
let root: string;
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-image-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const view = async (file: string) => {
	const tool = localViewImageTools({ cwd: root, home: root }).view_image;
	const output = await tool?.execute?.({ path: file }, {} as never);
	return tool?.toModelOutput?.({ output } as never);
};

it("shows an image by relative, absolute and home path", async () => {
	fs.writeFileSync(path.join(root, "a b.png"), PNG);
	for (const file of ["a b.png", path.join(root, "a b.png"), "~/a b.png"])
		expect(await view(file)).toMatchObject({
			type: "content",
			value: [
				{ type: "text" },
				{
					type: "file",
					mediaType: "image/png",
					data: { data: PNG.toString("base64") },
				},
			],
		});
});

it("says plainly what is not an image, missing, a folder or too large", async () => {
	fs.writeFileSync(path.join(root, "notes.png"), "just text");
	await expect(view("notes.png")).rejects.toThrow(/not a PNG, JPEG, GIF/);
	await expect(view("gone.png")).rejects.toThrow(/no file/i);
	await expect(view(".")).rejects.toThrow(/not a file/);
	fs.writeFileSync(
		path.join(root, "big.png"),
		Buffer.concat([PNG, Buffer.alloc(VIEW_IMAGE_LIMIT)]),
	);
	await expect(view("big.png")).rejects.toThrow(/smaller copy/);
});
