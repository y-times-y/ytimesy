import { inject, test } from "vitest";
import { knownBugJourney } from "../harness";
import { seedMessyStore } from "../many-chats";
import { PLACE_BUG_BRANCH } from "../web";

const context = inject("e2e");

// The shared invariant (a), held strictly: a chat's sidebar row mark and the
// place toggle above its composer say the same place. Every other journey
// only logs a mismatch (a known bug, fixed on PLACE_BUG_BRANCH); this one fails
// on it. Switch test.fails to test once that branch lands.
//
// The chat is a session imported whole from Claude Code (the store's
// importHistory, as continuing one session does), in a folder that is a
// project of this computer: its row says computer, its toggle says Cloud. A
// chat brought in by the bulk import from Settings agrees today.
test.fails(`an imported session's row mark and place toggle say the same place (known bug, fix on branch ${PLACE_BUG_BRANCH})`, () =>
	knownBugJourney(
		context,
		"place-invariant-imported",
		`an imported chat's place toggle says Cloud while its row says computer (branch ${PLACE_BUG_BRANCH})`,
		async (app, bugCheck) => {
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
			bugCheck(
				Boolean(place.mark && place.toggle && place.mark === place.toggle),
				`row mark ${place.mark}, place toggle ${place.toggle}`,
			);
		},
		{ repos: ["shop-app", "docs-site", "api"] },
	));
