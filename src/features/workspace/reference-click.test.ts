import { describe, expect, it } from "vitest";
import { referenceClick } from "./reference-click";

const repository = {
	fullName: "acme/app",
	installationId: 1,
	repositoryId: 9,
};
const base = {
	owner: "acme",
	repo: "app",
	repository,
	chatShowing: true,
	activeChatId: "chat-a",
};

describe("a pull request or issue clicked in a chat", () => {
	it("keeps the project of a repository that is not the open one's, so a chat starts there", () => {
		const elsewhere = { ...repository, projectId: "p2" };
		for (const kind of ["issue", "pull-request"] as const)
			expect(
				referenceClick({ ...base, repository: elsewhere, kind, number: 3 }),
			).toMatchObject({ action: "panel", item: { projectId: "p2" } });
	});

	it("the chat's own pull request opens its pull request panel", () => {
		expect(
			referenceClick({
				...base,
				kind: "pull-request",
				number: 7,
				chatPullRequest: { repositoryId: 9, number: 7 },
			}),
		).toEqual({ action: "own-pull-request" });
		// Known by its head branch alone (the chat's PR not read yet).
		expect(
			referenceClick({
				...base,
				kind: "pull-request",
				number: 7,
				ownerChat: { id: "chat-a", title: "This chat" },
			}),
		).toEqual({ action: "own-pull-request" });
	});

	it("another chat's pull request shows here, with that chat offered, never switching to it", () => {
		expect(
			referenceClick({
				...base,
				kind: "pull-request",
				number: 8,
				chatPullRequest: { repositoryId: 9, number: 7 },
				ownerChat: { id: "chat-b", title: "Parser work" },
			}),
		).toEqual({
			action: "panel",
			view: "pr",
			item: {
				kind: "pull-request",
				installationId: 1,
				repositoryId: 9,
				number: 8,
				url: "https://github.com/acme/app/pull/8",
				ownerChat: { id: "chat-b", title: "Parser work" },
			},
		});
	});

	it("a pull request no chat owns shows here, with no chat offered", () => {
		expect(
			referenceClick({ ...base, kind: "pull-request", number: 12 }),
		).toEqual({
			action: "panel",
			view: "pr",
			item: {
				kind: "pull-request",
				installationId: 1,
				repositoryId: 9,
				number: 12,
				url: "https://github.com/acme/app/pull/12",
			},
		});
	});

	it("an issue shows in the issues panel", () => {
		expect(referenceClick({ ...base, kind: "issue", number: 42 })).toEqual({
			action: "panel",
			view: "issues",
			item: {
				kind: "issue",
				installationId: 1,
				repositoryId: 9,
				number: 42,
				url: "https://github.com/acme/app/issues/42",
			},
		});
	});

	it("a pull request or issue of a repository the app cannot read opens GitHub", () => {
		const unreadable = { installationId: null, repositoryId: null };
		expect(
			referenceClick({
				...base,
				repository: unreadable,
				kind: "pull-request",
				number: 3,
			}),
		).toEqual({ action: "github" });
		expect(
			referenceClick({
				...base,
				repository: unreadable,
				kind: "issue",
				number: 3,
			}),
		).toEqual({ action: "github" });
	});

	it("a click on the Pull requests or Issues page (no chat showing) opens it on that page", () => {
		expect(
			referenceClick({
				...base,
				chatShowing: false,
				kind: "pull-request",
				number: 8,
				ownerChat: { id: "chat-b", title: "Parser work" },
			}),
		).toEqual({ action: "work-page" });
		expect(
			referenceClick({ ...base, chatShowing: false, kind: "issue", number: 4 }),
		).toEqual({ action: "work-page" });
	});

	it("no click ever switches chat", () => {
		const cases = [
			{
				kind: "pull-request" as const,
				ownerChat: { id: "chat-b", title: "B" },
			},
			{
				kind: "pull-request" as const,
				ownerChat: { id: "chat-a", title: "A" },
			},
			{ kind: "pull-request" as const },
			{ kind: "issue" as const },
		];
		for (const chatShowing of [true, false])
			for (const item of cases) {
				const click = referenceClick({
					...base,
					...item,
					chatShowing,
					number: 5,
				});
				expect(["own-pull-request", "panel", "work-page", "github"]).toContain(
					click.action,
				);
			}
	});
});
