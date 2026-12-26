import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// Seen on CI (super-agent): when the server reads the open chat slowly, the
// page streams and the chat's part is taken over late. By then the browser
// already had the list of computers, which the server's page never has, so the
// first draw held a line the server had not drawn: React threw the chat's page
// away and drew it again (error #418).
test("a chat the server reads slowly is not drawn twice when the page opens", () =>
	journey(context, "slow-chat-read-first-draw", async (app) => {
		await app.openThread(await app.threadByTitle("Thread 1"));
		const client = new pg.Client({ connectionString: context.databaseUrl });
		client.on("error", () => undefined);
		await client.connect();
		try {
			await client.query("begin");
			// The transcript cannot be read until this lets go.
			await client.query(
				"lock table agent_session_item in access exclusive mode",
			);
			const reloaded = app.reload();
			reloaded.catch(() => undefined);
			await delay(5000);
			await client.query("rollback");
			await reloaded;
		} finally {
			await client.end().catch(() => undefined);
		}
		await delay(2000);
		const { pageErrors } = await app.problems();
		expect(pageErrors, "page errors").toEqual([]);
	}));
