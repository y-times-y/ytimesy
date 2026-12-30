/**
 * What a click on a pull request or issue chip in a chat does. It never
 * switches chat: the item shows in the right side panel beside the chat, and
 * the chat that owns a pull request's branch is only offered ("Open its chat").
 */

/** A pull request or issue shown in the side panel after a click in a chat. */
export type PanelReference = {
	readonly kind: "pull-request" | "issue";
	readonly installationId: number;
	readonly repositoryId: number;
	readonly number: number;
	/** Its page on GitHub. */
	readonly url: string;
	/** The project its repository belongs to, when it is not the open one's. */
	readonly projectId?: string;
	/** Another chat whose branch is this pull request's head. */
	readonly ownerChat?: { readonly id: string; readonly title: string };
};

export type ReferenceClick =
	/** The chat's own pull request: the "pr" panel as before. */
	| { readonly action: "own-pull-request" }
	| {
			readonly action: "panel";
			readonly view: "pr" | "issues";
			readonly item: PanelReference;
	  }
	/** No chat is showing (the Pull requests or Issues page is): open it on that page. */
	| { readonly action: "work-page" }
	/** The app cannot read it: leave the link to GitHub. */
	| { readonly action: "github" };

export function referenceClick(input: {
	readonly kind: "pull-request" | "issue";
	readonly owner: string;
	readonly repo: string;
	readonly number: number;
	/** The repository the reference names (reference-repository.ts). */
	readonly repository: {
		readonly installationId?: number | null;
		readonly repositoryId?: number | null;
		readonly projectId?: string;
	};
	/** A chat fills the page (not the Pull requests, Issues or Memory page). */
	readonly chatShowing: boolean;
	readonly activeChatId?: string;
	/** The pull request this chat opened. */
	readonly chatPullRequest?: {
		readonly repositoryId: number;
		readonly number: number;
	};
	/** The chat whose branch is the pull request's head, when one is. */
	readonly ownerChat?: { readonly id: string; readonly title: string };
}): ReferenceClick {
	if (!input.chatShowing) return { action: "work-page" };
	const { installationId, repositoryId, projectId } = input.repository;
	const inProject = projectId ? { projectId } : {};
	if (!installationId || !repositoryId) return { action: "github" };
	const url = `https://github.com/${input.owner}/${input.repo}/${
		input.kind === "issue" ? "issues" : "pull"
	}/${input.number}`;
	if (input.kind === "issue")
		return {
			action: "panel",
			view: "issues",
			item: {
				kind: "issue",
				installationId,
				repositoryId,
				number: input.number,
				url,
				...inProject,
			},
		};
	const own =
		(input.chatPullRequest?.repositoryId === repositoryId &&
			input.chatPullRequest.number === input.number) ||
		(input.ownerChat !== undefined &&
			input.ownerChat.id === input.activeChatId);
	if (own) return { action: "own-pull-request" };
	return {
		action: "panel",
		view: "pr",
		item: {
			kind: "pull-request",
			installationId,
			repositoryId,
			number: input.number,
			url,
			...inProject,
			...(input.ownerChat
				? {
						ownerChat: {
							id: input.ownerChat.id,
							title: input.ownerChat.title,
						},
					}
				: {}),
		},
	};
}
