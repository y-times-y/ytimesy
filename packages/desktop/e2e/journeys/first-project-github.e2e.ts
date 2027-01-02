import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");
const INSTALL = "https://github.com/apps/ytimesy/installations/new";

// 2027-01-01: a new person signed in with GitHub, made a repository there and
// came back to nothing: the app was not installed, nothing said so, installing
// it ended on the front page, and the new (empty) repository was refused.
test("on the web, one Connect GitHub leads back to New project, and a repository made on GitHub is added by itself", () =>
	journey(context, "first-project-github", async () => {
		const web = await WebPage.open({ ...context, cookie: context.cookieNew });
		try {
			const { page } = web;
			const github = { installed: false, names: [] as string[] };
			const added: unknown[] = [];
			await page.route("**/api/github/repositories", (route) =>
				route.fulfill({
					json: {
						installationUrl: INSTALL,
						installed: github.installed,
						canCreateRepository: false,
						repositories: github.names.map((name, index) => ({
							installationId: 1,
							repositoryId: index + 1,
							fullName: `maya/${name}`,
							defaultBranch: "main",
							private: true,
						})),
					},
				}),
			);
			await page.route("**/api/projects", (route) => {
				if (route.request().method() !== "POST") return route.continue();
				added.push(route.request().postDataJSON());
				return route.fulfill({
					status: 409,
					json: { error: "The stand-in stops here." },
				});
			});
			// GitHub's pages: installing sends the browser to the site's own
			// address, as the app's settings may say; a new repository is a tab.
			const opened: string[] = [];
			await page.context().route("https://github.com/**", (route) => {
				const url = route.request().url();
				opened.push(url);
				if (!url.startsWith(INSTALL))
					return route.fulfill({
						contentType: "text/html",
						body: "<h1>GitHub</h1>",
					});
				github.installed = true;
				const state = new URL(url).searchParams.get("state");
				return route.fulfill({
					status: 302,
					headers: {
						location: `${new URL(page.url()).origin}/?installation_id=1&setup_action=install&state=${state}`,
					},
				});
			});

			await page.reload({ waitUntil: "domcontentloaded" });
			await web.openSidebar();
			await page.getByRole("button", { name: "New project" }).first().click();
			const connect = page.getByRole("button", { name: "Connect GitHub" });
			await connect.first().waitFor({ timeout: 20_000 });
			await web.keepEvidence("first-project-connect");
			expect(
				await page.getByRole("button", { name: "New repo" }).count(),
				"nothing that cannot work yet is offered",
			).toBe(0);

			// Installing comes back to New project in the app, not the front page.
			await connect.first().click();
			const newRepo = page.getByRole("button", { name: "New repo" });
			await newRepo.first().waitFor({ timeout: 30_000 });
			expect(opened[0]).toBe(`${INSTALL}?state=web`);
			await web.keepEvidence("first-project-connected");

			// Made on GitHub's own page, in a tab; not visible to the app at first.
			await newRepo.first().click();
			await page.getByLabel("New repository name").fill("my new app");
			const tab = page.waitForEvent("popup");
			await page.getByRole("button", { name: "Create on GitHub" }).click();
			await (await tab).close();
			expect(opened.at(-1)).toBe(
				"https://github.com/new?visibility=private&name=my-new-app",
			);
			await page.getByRole("button", { name: "Check again" }).click();
			expect(
				await web.shows("can’t see my-new-app yet"),
				"says why it is missing",
			).toBe(true);
			await web.keepEvidence("first-project-hidden");

			// Allowed there: coming back adds it, without choosing it again.
			github.names = ["my-new-app"];
			const again = page.waitForEvent("popup");
			await page.getByRole("button", { name: "Choose on GitHub" }).click();
			await (await again).close();
			await page.evaluate(() => window.dispatchEvent(new Event("focus")));
			const { ok } = await web.until(
				async () => added.length,
				(count) => count === 1,
				15_000,
			);
			expect(ok, "the new repository was added by itself").toBe(true);
			expect(added[0]).toEqual({
				installationId: 1,
				repositoryId: 1,
				branch: "main",
			});
		} catch (error) {
			await web.keepEvidence("first-project-github");
			throw error;
		} finally {
			await web.close();
		}
	}));
