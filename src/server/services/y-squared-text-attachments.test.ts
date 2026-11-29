import { describe, expect, it, vi } from "vitest";
import { withAttachmentNote } from "#/domain/message-attachment";
import {
	Y_SQUARED_TEXT_FILE_BYTES,
	ySquaredModelMessages,
} from "#/domain/y-squared-images";

vi.mock("../adapters/checkpoints/storage", () => ({
	downloadMessageAttachment: vi.fn(),
}));

const { ySquaredTextExpansions } = await import("./y-squared-text-attachments");

const att = (n: number, name: string, mediaType: string, size: number) => ({
	id: `00000000-0000-4000-8000-00000000000${n}`,
	name,
	mediaType,
	size,
});
const b64 = (text: string | Uint8Array) => Buffer.from(text).toString("base64");

async function prompt(
	files: ReturnType<typeof att>[],
	contents: Record<string, string>,
) {
	const messages = [
		{ role: "user" as const, content: withAttachmentNote("look", files) },
	];
	const expansions = await ySquaredTextExpansions(
		messages,
		async (id) => contents[id] ?? "",
	);
	return ySquaredModelMessages(messages, expansions)[0]?.content as string;
}

describe("Y² text attachments", () => {
	it("expands pasted text inline in a labelled fence", async () => {
		const file = att(1, "pasted-1.txt", "text/plain", 11);
		const text = await prompt([file], { [file.id]: b64("hello world") });
		expect(text).toContain("pasted-1.txt (1 KB)\nhello world\n```");
		expect(text).toContain("its text follows");
		expect(text).not.toContain("you cannot open it");
		expect(text).not.toContain("/tmp");
	});
	it("shows the first part of a long file with a note on forwarding it", async () => {
		const big = "a".repeat(Y_SQUARED_TEXT_FILE_BYTES + 5000);
		const file = att(1, "big.log", "text/plain", big.length);
		const text = await prompt([file], { [file.id]: b64(big) });
		expect(text).toContain("Shown: the first 24 KB of 29 KB");
		expect(text).toContain("`attachments`");
		expect(text.length).toBeLessThan(Y_SQUARED_TEXT_FILE_BYTES + 1000);
	});
	it("caps one message at 64 KB across files", async () => {
		const files = [1, 2, 3, 4].map((n) =>
			att(n, `f${n}.txt`, "text/plain", 30_000),
		);
		const contents = Object.fromEntries(
			files.map((f) => [f.id, b64("x".repeat(30_000))]),
		);
		const text = await prompt(files, contents);
		expect(text.length).toBeLessThan(66 * 1024 + 2000);
		expect(text).toContain("f1.txt (29 KB)");
		// Past the cap the files stay a name, forwardable as before.
		expect(text).toContain("f4.txt (text/plain, 29 KB); you cannot open it");
	});
	it("leaves binary and non-text files as a name", async () => {
		const png = att(1, "shot.png", "image/png", 10);
		const bin = att(2, "data.txt", "text/plain", 10);
		const text = await prompt([png, bin], {
			[bin.id]: b64(new Uint8Array([104, 0, 105])),
		});
		expect(text).toContain("Use view_image to look at it.");
		expect(text).toContain("data.txt (text/plain, 1 KB); you cannot open it");
	});
	it("a fence inside the file cannot close the block early", async () => {
		const file = att(1, "a.md", "text/markdown", 20);
		const text = await prompt([file], { [file.id]: b64("```js\nx\n```") });
		expect(text).toContain("````");
	});
});
