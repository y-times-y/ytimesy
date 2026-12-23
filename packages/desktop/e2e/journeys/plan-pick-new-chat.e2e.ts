import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { connectChatGptPlan } from "../cloud-plan";
import { journey } from "../harness";
import { PICK_TERRA } from "../plan-pick";
import { WebPage } from "../web";

const context = inject("e2e");

const REMEMBERED = `JSON.parse(localStorage.getItem("ytimesy-composer-choice") ?? "null")`;

// A model picked in a chat is what the next new chat opens on. One of the
// person's ChatGPT plan, picked in a chat on an API key, was saved with that
// chat's source: the new chat could not offer it and asked for a model.
test("in a browser, a ChatGPT plan's model picked in a chat on an API key is the one the next new chat opens on", () =>
	journey(context, "plan-pick-new-chat", async () => {
		const undoPlan = await connectChatGptPlan(context, "gpt-6.1-terra");
		const web = await WebPage.open(context);
		try {
			await web.openThreadByTitle("Thread 2");
			expect(await web.composerModel(), "before the pick").not.toMatch(
				/terra/i,
			);
			const picked = await web.until(
				() => web.page.evaluate(PICK_TERRA) as Promise<boolean>,
				(done) => done,
			);
			expect(picked.ok, "the plan's model is offered").toBe(true);
			await delay(500);
			expect
				.soft(await web.page.evaluate(REMEMBERED), "what is saved")
				.toEqual({
					harnessId: "codex",
					modelId: "gpt-6.1-terra",
				});
			await web.reload();
			await web.newChat();
			await delay(2000);
			expect(await web.composerModel(), "the new chat's model").toMatch(
				/terra/i,
			);
		} catch (error) {
			await web.keepEvidence("plan-pick-new-chat");
			throw error;
		} finally {
			await web.close();
			await undoPlan();
		}
	}));
