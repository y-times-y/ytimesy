import { inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");
const TIMES = Number(process.env.HYD_TIMES ?? 60);

test("restarts: the first drawing is the server's", { timeout: 3_000_000 }, () =>
	journey(
		context,
		"zz-hydration",
		async (app) => {
			await app.addProjectFromFolder();
			const chat = await app.startChat("Write the release notes", { folder: "shop-app" });
			await app.waitForReply(chat.chatId, "Write the release notes");
			let seen = 0;
			let bad = 0;
			for (let n = 1; n <= TIMES; n++) {
				await app.restart();
				const errors = (app as unknown as { pageErrors: string[] }).pageErrors.splice(0);
				if (errors.length) bad++;
				for (const e of errors) console.log("[hyd]", n, await app.path(), e);
				seen++;
			}
			console.log("[hyd] total", seen, "with errors", bad);
		},
		{ repos: ["shop-app"] },
	));
