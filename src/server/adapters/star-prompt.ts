import {
	alreadyStarredFromStatus,
	STAR_REPOSITORY,
	type StarPromptDecision,
	starResultFromStatus,
} from "#/domain/star-prompt";
import { isTestAccountId } from "#/domain/test-account";
import { githubAccessToken } from "../auth/github-connection";
import { database } from "./database";
import { githubClient } from "./github";

/**
 * Starring uses the person's GitHub App user token. GitHub lets that token
 * star only when the App has the account permission "Starring: Read and
 * write" and the person accepted it; until then PUT answers 403 or 404, and the
 * card opens the repository page instead.
 */
export type StarGithub = {
	/** The person's GitHub user token, or null when they have no GitHub login. */
	readonly token: (userId: string) => Promise<string | null>;
	/** The HTTP status of GET or PUT /user/starred/{owner}/{repo}. */
	readonly status: (token: string, method: "GET" | "PUT") => Promise<number>;
};

const defaultGithub: StarGithub = {
	token: async (userId) => {
		// The synthetic test account holds a read-only installation token: never star with it.
		if (isTestAccountId(userId)) return null;
		return githubAccessToken(userId).catch(() => null);
	},
	status: async (token, method) => {
		try {
			const response = await githubClient(token).request(
				`${method} /user/starred/{owner}/{repo}`,
				{ owner: STAR_REPOSITORY.owner, repo: STAR_REPOSITORY.name },
			);
			return response.status;
		} catch (error) {
			const status = (error as { status?: unknown }).status;
			if (typeof status === "number") return status;
			throw error;
		}
	},
};

async function decided(userId: string) {
	const result = await database().query(
		"select 1 from star_prompt where user_id=$1",
		[userId],
	);
	return Boolean(result.rowCount);
}

/** The first decision stays: a later one changes nothing. */
async function record(userId: string, decision: StarPromptDecision) {
	await database().query(
		"insert into star_prompt(user_id,decision) values($1,$2) on conflict(user_id) do nothing",
		[userId, decision],
	);
}

/**
 * Due unless the account decided already. A repository GitHub says is already
 * starred is recorded, so GitHub is asked once; a login that cannot say (no
 * login, an error) leaves the card due. canStar is false when there is no
 * login or GitHub refused to read stars (no Starring permission): the button
 * is then a plain link to the repository, so no popup blocker stands in the way.
 */
export async function readStarPrompt(
	userId: string,
	github: StarGithub = defaultGithub,
): Promise<{ due: boolean; canStar: boolean }> {
	if (await decided(userId)) return { due: false, canStar: false };
	const token = await github.token(userId);
	if (!token) return { due: true, canStar: false };
	const status = await github.status(token, "GET").catch(() => null);
	if (status !== null && alreadyStarredFromStatus(status)) {
		await record(userId, "already-starred");
		return { due: false, canStar: false };
	}
	return {
		due: true,
		canStar: status !== null && status !== 401 && status !== 403,
	};
}

export async function dismissStarPrompt(userId: string) {
	await record(userId, "dismissed");
}

/** The page opened the repository for the person to star there: done for this account. */
export async function openedStarPage(userId: string) {
	await record(userId, "opened");
}

/**
 * Stars the repository as the person. Any other outcome (no login, a token
 * that may not star, a GitHub failure) asks the page to open the repository
 * instead; either way the card is done for this account.
 */
export async function starRepository(
	userId: string,
	github: StarGithub = defaultGithub,
): Promise<"starred" | "open-page"> {
	const token = await github.token(userId);
	const status = token
		? await github.status(token, "PUT").catch(() => null)
		: null;
	const starred = status !== null && starResultFromStatus(status) === "starred";
	await record(userId, starred ? "starred" : "opened");
	return starred ? "starred" : "open-page";
}
