import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	CLAUDE_CONNECTION_DROPS,
	CLAUDE_NO_ANSWER,
	type Desktop,
	journey,
} from "../harness";

const context = inject("e2e");

// 2026-12-29: the internet dropped while Claude Code waited for the model. The
// chat said "Thinking" for over a minute, as if the app were slow. It says what
// is known of the connection, and nothing about it when a slow answer is only slow.

const line = (app: Desktop) =>
	app.c.eval<string>(
		`document.querySelector('[data-kind="working"]')?.innerText ?? ""`,
		false,
	);

async function until(app: Desktop, what: RegExp, seconds: number) {
	const end = Date.now() + seconds * 1000;
	const seen = new Set<string>();
	for (;;) {
		const now = await line(app);
		seen.add(now.replace(/\d+/g, "N"));
		if (what.test(now)) return;
		if (Date.now() > end)
			throw new Error(`Never saw ${what}; saw ${[...seen].join(" | ")}`);
		await delay(100);
	}
}

test("a chat whose connection drops says so, and a slow answer does not", async () => {
	// Stands for Claude's address: open, then gone, then open again.
	let server = net.createServer((socket) => socket.destroy());
	const listen = (port: number) =>
		new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
	await listen(0);
	const { port } = server.address() as net.AddressInfo;
	try {
		await journey(
			context,
			"connection-dropped",
			async (app) => {
				await app.addProjectFromFolder();
				const ask = `Look here ${CLAUDE_CONNECTION_DROPS}`;
				const { chatId } = await app.startChat(ask, { source: "claude-code" });
				await until(app, /^Connection dropped, retrying$/, 30);
				await app.shot("connection-dropped");
				await app.waitForState(chatId, "idle", 30_000);
				expect(await line(app)).toBe("");

				// Slow, with a connection that works.
				await app.send(`Slow one ${CLAUDE_NO_ANSWER}`);
				await until(app, /^Thinking, 1[5-9]s$/, 40);
				await new Promise((done) => server.close(done));
				await until(app, /^Can.t reach Claude, still trying$/, 20);
				await app.shot("claude-not-reached");
				server = net.createServer((socket) => socket.destroy());
				await listen(port);
				await until(app, /^Thinking/, 10);
				await app.waitForState(chatId, "idle", 40_000);
				expect(await line(app)).toBe("");

				const { toasts, pageErrors } = await app.problems();
				expect(toasts).toEqual([]);
				expect(pageErrors).toEqual([]);
			},
			{
				repos: ["shop-app"],
				claudeCode: true,
				env: () => ({ YTIMESY_DEV_CLAUDE_REACH: `http://127.0.0.1:${port}` }),
			},
		);
	} finally {
		server.close();
	}
});
