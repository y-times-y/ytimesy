import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { eventually } from "../move";

const context = inject("e2e");

// The owner's report (2026-12-27): a video attached to a chat on this computer
// was refused by the attachment size limit, although the agent can open the
// file where it is.

/** Picks files with the paperclip, as real files on disk. */
async function pick(app: Desktop, files: string[]) {
	const { result } = (await app.c.send("Runtime.evaluate", {
		expression: `[...document.querySelectorAll('.session-composer input[type=file]')].at(-1)`,
	})) as { result: { objectId: string } };
	await app.c.send("DOM.setFileInputFiles", {
		files,
		objectId: result.objectId,
	});
}

const TILES = `document.querySelectorAll('.session-composer .attachment-tiles > li').length`;
const ALERTS = `[...document.querySelectorAll('.session-composer [role=alert]')].map((e) => e.innerText).join(' ')`;

test("a video or a file over 10 MB goes into a chat on this computer as its path, and reaches the agent", () =>
	journey(
		context,
		"big-file-by-path",
		async (app) => {
			const folder = mkdtempSync(join(tmpdir(), "yt big files "));
			try {
				const video = join(folder, "my clip.mp4");
				const data = join(folder, "data.csv");
				const image = join(folder, "shot.png");
				writeFileSync(video, "video");
				writeFileSync(data, "");
				truncateSync(data, 30 * 1024 * 1024);
				writeFileSync(
					image,
					Buffer.from(
						"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
						"base64",
					),
				);
				await app.addProjectFromFolder();
				const hello = "Hello before the files";
				const { chatId } = await app.startChat(hello);
				await app.waitForReply(chatId, hello);

				await pick(app, [video, data, image]);
				await eventually(
					async () => (await app.composerText()).includes("data.csv"),
					"the paths in the message box",
				);
				expect((await app.composerText()).trim()).toBe(`"${video}" "${data}"`);
				expect(await app.c.eval<number>(TILES, false)).toBe(1);
				expect(await app.c.eval<string>(ALERTS, false)).toBe("");

				// The message starts with the paths: it is a message, not a command.
				await app.typeEnter();
				await eventually(
					() =>
						app.model.requests.some((request) =>
							request.lastUser.includes(`"${video}" "${data}"`),
						),
					"the message with the paths at the model",
				);
				await app.waitForState(chatId, "idle");
			} finally {
				rmSync(folder, { recursive: true, force: true });
			}
		},
		{ repos: ["shop-app"] },
	));
