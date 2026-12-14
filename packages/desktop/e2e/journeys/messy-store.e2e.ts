import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { seedMessyStore } from "../many-chats";
import { WebPage } from "../web";

const context = inject("e2e");

// A store as a Mac that has used the app for a while holds it (many-chats.ts,
// seedMessyStore): imported Claude Code and Codex sessions, older chats with
// thin meta, a chat moved to this computer and back to the cloud, projects
// with and without a Super agent and one made from a chat's folder. Every chat
// the app lists is opened twice in the app and once in the browser, with the
// shared invariants on (harness.ts, web.ts): no error screen, no error toast,
// no page error after load, one composer model per chat, and the row's place
// mark against the place toggle (a known bug, logged).

const REPOS = { repos: ["shop-app", "docs-site", "api"] };

async function seed(app: Desktop) {
	let seeded: ReturnType<typeof seedMessyStore> | undefined;
	await app.whileClosed(() => {
		seeded = seedMessyStore({
			profile: app.profile,
			folders: {
				shop: app.repos["shop-app"] as string,
				docs: app.repos["docs-site"] as string,
				api: app.repos.api as string,
			},
			localRoute: "local/anthropic/claude-e2e-seeded",
		});
	});
	if (!seeded) throw new Error("The store was not seeded");
	return seeded;
}

/** The kinds both lists show: not the chat moved back to the cloud, not the one with no meta (the gap journey below). */
const SHOWN = ["claude", "codex", "folderOnly", "ranHere"] as const;

test("a store with imports, older meta and a chat moved back to the cloud: every chat opens in the app and on the web with nothing wrong", () =>
	journey(
		context,
		"messy-store",
		async (app) => {
			const seeded = await seed(app);
			const listed = new Set((await app.chats()).map((chat) => chat.id));
			const own = SHOWN.map((kind) => [kind, seeded[kind]] as const);
			expect(
				own.filter(([, id]) => !listed.has(id)).map(([kind]) => kind),
				"seeded chats the app lists",
			).toEqual([]);

			const problems: string[] = [];
			for (const round of [1, 2])
				for (const [kind, chatId] of own) {
					const mismatches = app.placeMismatches.length;
					try {
						await app.openThread(chatId);
					} catch (error) {
						problems.push(`app round ${round}, ${kind}: ${String(error)}`);
						continue;
					}
					if (app.placeMismatches.length > mismatches)
						console.error(
							`[e2e] messy-store: the place mismatch is the ${kind} chat`,
						);
					const screen = await app.errorScreen();
					if (screen) problems.push(`app round ${round}, ${kind}: ${screen}`);
				}
			expect(problems, "every chat opens in the app").toEqual([]);

			const web = await WebPage.open(context);
			try {
				await web.openSettled();
				for (const [kind, chatId] of own) {
					if (!(await web.row(chatId, 30_000))) {
						problems.push(`web, ${kind}: not listed`);
						continue;
					}
					try {
						await web.openThread(chatId);
					} catch (error) {
						problems.push(`web, ${kind}: ${String(error)}`);
					}
				}
				expect(problems, "every chat opens on the web").toEqual([]);
				expect(await web.problems(), "nothing went wrong on the page").toEqual({
					toasts: [],
					failures: [],
					pageErrors: [],
					models: [],
					places: [],
				});
			} catch (error) {
				await web.keepEvidence("messy-store");
				throw error;
			} finally {
				await web.close();
			}
		},
		REPOS,
	));

// The app and the web list the same chats of the same store (one rule:
// listedOnComputer): neither lists the chat moved back to the cloud (the
// cloud's list holds it) nor the older chat with no meta (it has no folder to
// run in). The web listed both before, under the computer's name.
test("the app and the web list the same chats of a messy store", () =>
	journey(
		context,
		"messy-store-lists",
		async (app) => {
			const seeded = await seed(app);
			const kindOf = new Map(
				Object.entries(seeded).map(([kind, id]) => [id, kind]),
			);
			await app.openSidebar();
			const inApp = new Set(
				Object.values(await app.sidebarGroups())
					.flat()
					.filter((id) => kindOf.has(id)),
			);
			const web = await WebPage.open(context);
			try {
				// The computer's list arrives, then its older chats fold into Settled:
				// read until the web shows what the app does (or 90 s).
				const read = await web.until(
					async () => {
						await web.openSettled();
						return (await web.threadIds()).filter((id) => kindOf.has(id));
					},
					(ids) => [...inApp].every((id) => ids.includes(id)),
					90_000,
				);
				const inWeb = new Set(read.last ?? []);
				const onlyApp = [...inApp].filter((id) => !inWeb.has(id));
				const onlyWeb = [...inWeb].filter((id) => !inApp.has(id));
				const name = (ids: string[]) => ids.map((id) => kindOf.get(id));
				expect(
					{ onlyApp: name(onlyApp), onlyWeb: name(onlyWeb) },
					"chats only one of the two lists",
				).toEqual({ onlyApp: [], onlyWeb: [] });
				expect(inWeb.has(seeded.moved), "the web lists the moved chat").toBe(
					false,
				);
			} finally {
				await web.close();
			}
		},
		REPOS,
	));
