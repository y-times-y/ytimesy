import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

// Grok 5 Beta is open to some accounts only. The app asks xAI which models the
// Grok login on this computer has: an account with it can pick it and chat on
// it, an account without it never sees it, and both keep the other models.

/** What the app last read from xAI for this login. */
const own = (app: Desktop) =>
	app.c.eval<string[] | null>(
		"window.ytimesyDesktop.local.status().then((s) => s.planModels?.xai?.map((m) => m.id) ?? null)",
	);

test("an account that has Grok 5 Beta can pick it and chat on it", () =>
	journey(
		context,
		"grok-own-models-with",
		async (app) => {
			await waitUntil(
				async () => (await own(app))?.includes("grok-5-beta") === true,
				"the account's own model list",
				60_000,
			);
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("Tidy the parser", {
				source: "x-ai",
				model: "Grok 5 Beta",
			});
			await app.waitForReply(chatId, "Tidy the parser");
			const asked = app.model.requestsFor("Tidy the parser");
			expect(asked.length).toBeGreaterThan(0);
			expect(new Set(asked.map((one) => one.model))).toEqual(
				new Set(["grok-5-beta"]),
			);
			// Whatever effort it carries is one Grok 5 Beta takes.
			for (const { effort } of asked)
				if (effort)
					expect(["low", "medium", "high", "max"]).toContain(
						(JSON.parse(effort) as { effort?: string }).effort,
					);
			const choices = await app.modelChoices("x-ai");
			expect(choices).toEqual(
				expect.arrayContaining(["Grok 5 Beta", "Grok 4.7", "Grok 4.6"]),
			);
			await app.shot("grok-own-models-with");
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{
			repos: ["parser-app"],
			grok: "plan",
			grokModels: ["grok-4.7", "grok-4.6", "grok-5-beta"],
		},
	));

test("an account without Grok 5 Beta never sees it, and keeps the others", () =>
	journey(
		context,
		"grok-own-models-without",
		async (app) => {
			await waitUntil(
				async () => (await own(app))?.includes("grok-4.7") === true,
				"the account's own model list",
				60_000,
			);
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("Tidy the parser", {
				source: "x-ai",
				model: "Grok 4.7",
			});
			await app.waitForReply(chatId, "Tidy the parser");
			const choices = await app.modelChoices("x-ai");
			expect(choices).toEqual(expect.arrayContaining(["Grok 4.7", "Grok 4.6"]));
			expect(choices).not.toContain("Grok 5 Beta");
			await app.shot("grok-own-models-without");
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{
			repos: ["parser-app"],
			grok: "plan",
			grokModels: ["grok-4.7", "grok-4.6"],
		},
	));
