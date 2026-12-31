import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { onChatGptPlan } from "../cloud-plan";
import { journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");
const LONG = "Long thread";
const REFUSED = "Your API key was rejected. Replace it in Settings > Agents.";

/** The chat ran on the person's own endpoint, whose provider refused the key. */
async function refusedOnOwnKey(chatId: string) {
	const db = new pg.Client({ connectionString: context.databaseUrl });
	await db.connect();
	const id = randomUUID();
	await db.query(
		`insert into model_connection(id,user_id,provider,label,base_url,sealed_credential,models,revision)
		 select $1,user_id,'compatible','DeepSeek','https://models.example.com/v1','e2e',$2::jsonb,$3
		 from agent_session where id=$4`,
		[
			id,
			JSON.stringify([{ id: "deepseek-chat", label: "DeepSeek Chat" }]),
			randomUUID(),
			chatId,
		],
	);
	await db.query(
		`update agent_session set harness='api',listed_model_id=$2,turn_status='failed',
		 items=items || $3::jsonb where id=$1`,
		[
			chatId,
			`api/${id}/deepseek-chat`,
			JSON.stringify([
				{ kind: "userMessage", id: randomUUID(), text: "Add a changelog" },
				{ kind: "error", id: `${randomUUID()}:error`, message: REFUSED },
			]),
		],
	);
	return {
		sent: async () =>
			(
				await db.query<{ harness: string; model: string; asked: boolean }>(
					`select s.harness, t.model_id as model,
					 t.messages::text like '%Continue where you left off.%' as asked
					 from api_turn t join agent_session s on s.id=t.session_id
					 where s.id=$1 order by t.created_at desc limit 1`,
					[chatId],
				)
			).rows[0],
		undo: async () => {
			await db.query("delete from model_connection where id=$1", [id]);
			await db.end();
		},
	};
}

// 2026-12-30: the most active person sent three messages on their own key from
// a phone, each failed, and the chat only named a settings page. The row now
// opens that key's form, or goes on with a plan they already have.
test("on a phone, a refused key's message opens that key's form, and goes on with the signed-in plan", () =>
	journey(context, "rejected-key-way-on", async () => {
		const web = await WebPage.open({ ...context });
		let undoPlan: (() => Promise<void>) | null = null;
		let chat: Awaited<ReturnType<typeof refusedOnOwnKey>> | null = null;
		try {
			const { page } = web;
			const chatId = await web.openThreadByTitle(LONG);
			undoPlan = await onChatGptPlan(context, chatId, "gpt-6.1-terra");
			chat = await refusedOnOwnKey(chatId);
			await page.setViewportSize({ width: 390, height: 844 });
			await web.reload();
			// The desktop-width visit left the sidebar open, over the chat.
			const sidebar = () =>
				page.evaluate<string>("document.documentElement.dataset.sidebar ?? ''");
			if ((await sidebar()) === "open")
				// Beside the open sidebar: the dimmed chat closes it.
				await page.mouse.click(350, 420);
			await expect.poll(sidebar, { timeout: 10_000 }).not.toBe("open");
			await page.waitForTimeout(400);
			const row = page.locator('.session-activity[data-kind="error"]').last();
			await expect
				.poll(() => row.innerText(), { timeout: 60_000 })
				.toContain("DeepSeek rejected your API key.");
			const goOn = row.getByRole("button", { name: /^Continue on GPT-6\.1/ });
			await goOn.waitFor({ timeout: 30_000 });
			const replace = row.getByRole("button", { name: "Replace key" });
			for (const button of [replace, goOn]) {
				const box = await button.boundingBox();
				expect(box?.height, "tall enough for a thumb").toBeGreaterThanOrEqual(
					40,
				);
				expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390);
			}
			if (process.env.E2E_SHOTS)
				await page.screenshot({
					path: `${process.env.E2E_SHOTS}/rejected-key-row.png`,
				});

			await replace.click();
			const form = page.locator("form.settings-form-grid");
			await form.waitFor({ timeout: 20_000 });
			const tab = page.locator('.settings-nav [aria-current="page"]');
			expect((await tab.innerText()).trim()).toBe("Agents");
			const tabBox = await tab.boundingBox();
			expect(tabBox?.x, "the open section's tab is in view").toBeGreaterThan(0);
			expect((tabBox?.x ?? 0) + (tabBox?.width ?? 999)).toBeLessThan(390);
			expect(await form.locator("input").first().inputValue()).toBe("DeepSeek");
			await expect
				.poll(() =>
					page.evaluate("document.activeElement?.getAttribute('type') ?? ''"),
				)
				.toBe("password");
			if (process.env.E2E_SHOTS)
				await page.screenshot({
					path: `${process.env.E2E_SHOTS}/rejected-key-form.png`,
				});
			await page.keyboard.press("Escape");
			await form.waitFor({ state: "hidden", timeout: 10_000 });

			await goOn.click();
			expect(await web.shows("Continue where you left off.")).toBe(true);
			await expect
				.poll(() => chat?.sent(), { timeout: 30_000 })
				.toEqual({
					harness: "codex",
					model: "gpt-6.1-terra",
					asked: true,
				});
			// The next messages run on the plan too, and the composer says so.
			expect(await web.composerModel()).toMatch(/terra/i);
			expect(await row.getByRole("button").count()).toBe(0);
			expect.soft(web.pageErrors, "no page error").toEqual([]);
			if (process.env.E2E_SHOTS)
				await page.screenshot({
					path: `${process.env.E2E_SHOTS}/rejected-key-continued.png`,
				});
		} catch (error) {
			await web.keepEvidence("rejected-key-way-on");
			throw error;
		} finally {
			await web.close();
			await undoPlan?.();
			await chat?.undo();
		}
	}));
