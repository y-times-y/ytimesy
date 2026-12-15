import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { seedMessyStore } from "../many-chats";

const context = inject("e2e");

// The shared invariant (a), on its own: a chat's sidebar row mark and the
// place toggle above its composer say the same place (one rule since #350:
// chat-place-toggle.ts). Every journey fails on a mismatch at any open; this
// one names the case that broke it before.
//
// The chat is a session imported whole from Claude Code (the store's
// importHistory, as continuing one session does), in a folder that is a
// project of this computer: its row said computer while its toggle said Cloud.
test("an imported session's row mark and place toggle say the same place", () =>
	journey(
		context,
		"place-invariant-imported",
		async (app) => {
			let claude = "";
			await app.whileClosed(() => {
				claude = seedMessyStore({
					profile: app.profile,
					folders: {
						shop: app.repos["shop-app"] as string,
						docs: app.repos["docs-site"] as string,
						api: app.repos.api as string,
					},
					localRoute: "local/anthropic/claude-e2e-seeded",
				}).claude;
			});
			await app.openThread(claude);
			const place = await app.placeOf(claude);
			expect(place.mark, "the row's place mark").toBeTruthy();
			expect(place.toggle, "the place toggle").toBe(place.mark);
		},
		{ repos: ["shop-app", "docs-site", "api"] },
	));
