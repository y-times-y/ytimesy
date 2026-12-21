import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { waitUntil } from "../mods";
import { headline, openUsage } from "../usage-tab";

const context = inject("e2e");

// The owner's report (beta.9 smoke): after about 7 turns on real Claude Code
// and Codex plan logins the Usage tab said "19K tokens, 1 turn". Every
// finished turn counts, whichever route ran it; a turn whose route reports no
// token count is still a turn.
test("turns on a Claude Code login and a Codex login are all counted in the app's usage, with their tokens", () =>
	journey(
		context,
		"usage-plan-logins",
		async (app) => {
			// The fake key goes: the Codex CLI login is taken into use by itself.
			await app.c.eval(
				"window.ytimesyDesktop.local.setModelKey('anthropic', null)",
			);
			await waitUntil(
				async () =>
					(
						(await app.c.eval<{ providers?: string[] }>(
							"window.ytimesyDesktop.local.status()",
						)) ?? {}
					).providers?.includes("codex") === true,
				"the Codex login taken into use",
				60_000,
			);
			await app.addProjectFromFolder();
			const claude = await app.startChat("Plan usage claude one", {
				source: "claude-code",
			});
			await app.waitForReply(claude.chatId, "Plan usage claude one");
			await app.send("Plan usage claude two");
			await app.waitForReply(claude.chatId, "Plan usage claude two");
			const codex = await app.startChat("Plan usage codex one", {
				source: "codex",
			});
			await app.waitForReply(codex.chatId, "Plan usage codex one");
			await app.send("Plan usage codex two");
			await app.waitForReply(codex.chatId, "Plan usage codex two");

			const usage = await app.c.eval<{
				rows: {
					modelId: string;
					turns: number;
					unknownTurns: number;
					inputTokens: number;
				}[];
			}>("window.ytimesyDesktop.chats.usage()");
			const claudeRows = usage.rows.filter((r) => /claude/i.test(r.modelId));
			const codexRows = usage.rows.filter((r) => !/claude/i.test(r.modelId));
			const turns = (rows: typeof usage.rows) =>
				rows.reduce((n, r) => n + r.turns, 0);
			const sum = (
				rows: typeof usage.rows,
				key: "inputTokens" | "unknownTurns",
			) => rows.reduce((n, r) => n + r[key], 0);
			expect(turns(claudeRows), "Claude Code turns").toBeGreaterThanOrEqual(2);
			expect(turns(codexRows), "Codex turns").toBeGreaterThanOrEqual(2);
			// The CLI reports its tokens (the fake one does, as the real one does).
			expect(
				sum(claudeRows, "inputTokens"),
				"Claude Code tokens",
			).toBeGreaterThan(0);
			expect(
				sum(claudeRows, "unknownTurns"),
				`Claude Code turns without counts (rows: ${JSON.stringify(usage.rows)})`,
			).toBe(0);
			expect(sum(codexRows, "inputTokens"), "Codex tokens").toBeGreaterThan(0);

			// The tab shows all of them.
			await openUsage(app);
			await waitUntil(
				async () => (await headline(app)).turns >= 4,
				"the tab counts the four turns",
			);
		},
		{ repos: ["stick-app"], claudeCode: true, codexCli: true },
	));
