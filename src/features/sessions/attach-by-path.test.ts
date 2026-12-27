import { expect, it } from "vitest";
import { attachOrName } from "./attach-by-path";

const MB = 1024 * 1024;
const file = (name: string, size: number, type = "") =>
	({ name, size, type, lastModified: 1 }) as File;
const here = (added: File) => `/Users/me/Movies/${added.name}`;

it("a big file in a chat on this computer goes by its path", () => {
	const big = file("data.csv", 11 * MB);
	expect(attachOrName([], [big], here)).toEqual({
		files: [],
		paths: ['"/Users/me/Movies/data.csv"'],
	});
});

it("a video goes by its path at any size, a small image is attached", () => {
	const image = file("shot.png", MB, "image/png");
	expect(
		attachOrName([], [image, file("clip.mp4", MB, "video/mp4")], here),
	).toEqual({ files: [image], paths: ['"/Users/me/Movies/clip.mp4"'] });
});

it("a path with spaces stays one path", () => {
	expect(
		attachOrName([], [file("my clip.mov", MB, "video/quicktime")], here).paths,
	).toEqual(['"/Users/me/Movies/my clip.mov"']);
});

it("files past the count or the total go by path, those attached stay", () => {
	const attached = [file("a.pdf", 9 * MB), file("b.pdf", 9 * MB)];
	const small = file("c.png", MB, "image/png");
	expect(attachOrName(attached, [file("d.pdf", 5 * MB), small], here)).toEqual({
		files: [...attached, small],
		paths: ['"/Users/me/Movies/d.pdf"'],
	});
});

it("a cloud chat, or a file that is not on disk, is attached as before", () => {
	const big = file("clip.mp4", 11 * MB, "video/mp4");
	expect(attachOrName([], [big], null)).toEqual({ files: [big], paths: [] });
	expect(attachOrName([], [big], () => "")).toEqual({
		files: [big],
		paths: [],
	});
});
