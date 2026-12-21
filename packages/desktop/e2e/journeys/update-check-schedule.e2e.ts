import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

type Entry = { call: string; at: number };

// An app that stays open and minimized must still hear about a release: it
// checks soon after launch, tries a failed check once more shortly after, checks
// when the computer wakes, and finds a feed published later at its next poll
// (no restart). The waits are shortened for the run (the product's own are
// asserted in updates.test.ts).
test("an open app finds an update published later: first check, one retry after a failure, a check on wake, then the poll", () =>
	journey(
		context,
		"update-check-schedule",
		async (app) => {
			const dir = app.dir;
			const log = join(dir, "update.log");
			const entries = (call: string) =>
				existsSync(log)
					? readFileSync(log, "utf8")
							.split("\n")
							.filter(Boolean)
							.map((line) => JSON.parse(line) as Entry)
							.filter((entry) => entry.call === call)
					: [];
			const until = async (what: string, ok: () => boolean, ms = 60_000) => {
				const end = Date.now() + ms;
				while (!ok()) {
					if (Date.now() > end)
						throw new Error(`Timed out waiting for ${what}`);
					await delay(200);
				}
			};
			const view = () =>
				app.c.eval<{ kind: string }>("window.ytimesyDesktop.updates.state()");

			// The first check fails (the feed does not answer), and is tried once more.
			await until("the first check", () => entries("check").length >= 1);
			await until(
				"the retry of the failed check",
				() => entries("check").length >= 2,
			);
			// One retry only: nothing else asks before the poll or a wake.
			await delay(3_000);
			expect(
				entries("check").length,
				"a failed check retried more than once",
			).toBe(2);
			expect((await view()).kind).not.toBe("ready");

			// The computer wakes: a check follows.
			const checksBeforeWake = entries("check").length;
			writeFileSync(join(dir, "wake"), "");
			await until("the wake", () => entries("wake").length === 1);
			await until(
				"the check after the wake",
				() => entries("check").length > checksBeforeWake,
			);

			// The feed gets the release after launch: the next poll finds it, no restart.
			writeFileSync(join(dir, "published"), "");
			const end = Date.now() + 90_000;
			let kind = (await view()).kind;
			while (kind !== "ready" && Date.now() < end) {
				await delay(500);
				kind = (await view()).kind;
			}
			expect(kind, "the published update was never found").toBe("ready");
		},
		{
			env: (dir) => ({
				YTIMESY_DEV_UPDATE_READY: "9.9.9",
				YTIMESY_DEV_UPDATE_LOG: join(dir, "update.log"),
				YTIMESY_DEV_UPDATE_AVAILABLE_FILE: join(dir, "published"),
				YTIMESY_DEV_UPDATE_WAKE_FILE: join(dir, "wake"),
				YTIMESY_DEV_UPDATE_FAIL_CHECKS: "1",
				YTIMESY_DEV_UPDATE_RETRY_MS: "3000",
				YTIMESY_DEV_UPDATE_RESUME_DELAY_MS: "1500",
				YTIMESY_DEV_UPDATE_POLL_MS: "40000",
			}),
		},
	));
