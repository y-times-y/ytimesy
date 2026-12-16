import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// The owner's report: hovering a chat on this computer in the sidebar showed no
// Model row, though a cloud chat's card does. A chat made here keeps its model
// with the chat (the store's display fields), and the computer's chat list did
// not carry it to the row.
test("hovering a chat on this computer shows its model with the maker's mark, and the model it was switched to", () =>
	journey(
		context,
		"hover-model-local-chats",
		async (app) => {
			await app.addProjectFromFolder();
			const a = await app.startChat("Alpha first", { model: 0 });
			await app.waitForReply(a.chatId, "Alpha first");
			const sent = app.model.requestsFor("Alpha first")[0]?.model;
			expect(sent).toBeTruthy();

			const card = await app.hoverThreadCard(a.chatId);
			expect(card.facts.Machine, "this computer, no cloud machine").toContain(
				"This computer",
			);
			expect(card.modelLogo, "the maker's mark").toBe(true);
			// The card names the model the turn really ran on.
			const id = decodeURIComponent(card.modelTitle ?? "");
			expect(id.endsWith(sent ?? "?"), `${id} is ${sent}`).toBe(true);
			expect(card.facts.Model).toBeTruthy();

			// A second chat switched to another model shows that one.
			const b = await app.startChat("Bravo first", { model: 1 });
			await app.waitForReply(b.chatId, "Bravo first");
			const sentB = app.model.requestsFor("Bravo first")[0]?.model;
			expect(sentB).not.toBe(sent);
			const cardB = await app.hoverThreadCard(b.chatId);
			expect(
				decodeURIComponent(cardB.modelTitle ?? "").endsWith(sentB ?? "?"),
			).toBe(true);
			expect(cardB.modelLogo).toBe(true);
		},
		{ repos: ["stick-app"] },
	));
