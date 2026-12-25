/**
 * Moving a chat between this computer and the cloud, as a person does it with
 * the place toggle: the pieces the move journeys share. The repository's
 * "GitHub" remote is a bare folder in the journey's own HOME, so a push is
 * real git and never leaves this computer.
 */
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import type { Desktop, E2eContext, ModelRequest } from "./harness";

/** The app writes the Mac's move question here and waits for `<file>.answer` (devMoveAnswer, a development build only). */
export const moveQuestionFile = (dir: string) => join(dir, "move-question");
export const moveQuestionEnv = (dir: string) => ({
	YTIMESY_DEV_MOVE_QUESTION: moveQuestionFile(dir),
});

export type MoveQuestion = {
	readonly branch: string;
	readonly repository: string;
	readonly files: readonly string[];
	readonly secrets: readonly string[];
	readonly historyItems: number;
};

/** The questions the Mac asked so far. */
export function moveQuestions(app: Desktop): MoveQuestion[] {
	const file = moveQuestionFile(app.dir);
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as MoveQuestion);
}

/** The person's click on the Mac's question. */
export function answerMove(app: Desktop, yes: boolean) {
	const answer = `${moveQuestionFile(app.dir)}.answer`;
	// Whole at once: the app reads it as soon as it is there, and an empty one is a no.
	writeFileSync(`${answer}.new`, yes ? "yes" : "no");
	renameSync(`${answer}.new`, answer);
}

/** The stack's database, for what the server really holds. */
export async function serverOf(context: E2eContext) {
	const client = new pg.Client({ connectionString: context.databaseUrl });
	await client.connect();
	return {
		client,
		/** The chat as the server holds it; null while it has no record of it. */
		async chat(chatId: string) {
			const { rows } = await client.query<{
				place: string;
				home: string;
				turn_status: string;
			}>(
				"select execution_place as place, content_home as home, turn_status from agent_session where id=$1",
				[chatId],
			);
			return rows[0] ? { ...rows[0], items: await this.items(chatId) } : null;
		},
		/** The chat's items on the server, in order. */
		async items(chatId: string) {
			const { rows } = await client.query<{
				item: { kind?: string; text?: string };
			}>(
				"select item from agent_session_item where session_id=$1 order by position",
				[chatId],
			);
			return rows.map((row) => row.item);
		},
		/** Items on their way to the cloud, before the move is made. */
		async staged() {
			const { rows } = await client.query<{ n: string }>(
				"select count(*)::text n from device_move_staging",
			);
			return Number(rows[0]?.n);
		},
		close: () => client.end(),
	};
}

export type Server = Awaited<ReturnType<typeof serverOf>>;

/**
 * The first repository gets a GitHub remote whose pushes land in a bare
 * folder, and the account has answered the cloud question (Settings, Privacy):
 * without that answer the server refuses to take a chat's history.
 */
export async function readyToMove(app: Desktop, server: Server, repo: string) {
	await server.client.query(
		`insert into training_consent(user_id,enabled,policy_version,source)
		 select distinct user_id,false,'e2e','settings' from local_device d
		 where not exists (select 1 from training_consent t where t.user_id=d.user_id)`,
	);
	const { rows } = await server.client.query<{ full_name: string }>(
		"select full_name from project where full_name like '%/%' order by created_at limit 1",
	);
	const fullName = rows[0]?.full_name;
	if (!fullName) throw new Error("The stack has no project with a repository");
	const bare = join(app.dir, "remote.git");
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			env: {
				...process.env,
				HOME: app.home,
				GIT_CONFIG_GLOBAL: join(app.home, ".gitconfig"),
			},
		}).trim();
	rmSync(bare, { recursive: true, force: true });
	mkdirSync(bare, { recursive: true });
	git(bare, "init", "--quiet", "--bare", "-b", "main");
	const folder = app.repos[repo] as string;
	const url = `https://github.com/${fullName}.git`;
	git(folder, "remote", "add", "origin", url);
	git(folder, "config", `url.${bare}.insteadOf`, url);
	git(folder, "push", "--quiet", "origin", "HEAD:main");
	return {
		fullName,
		/** The branches the "GitHub" remote holds. */
		branches: () =>
			git(bare, "for-each-ref", "--format=%(refname:short)", "refs/heads")
				.split("\n")
				.filter(Boolean),
	};
}

/** The person's words that approve the plan. */
export const YES = "yes, go ahead";
export const PLAN_SHOWN = "PLAN-SHOWN";
export const MOVED = "MOVE-DONE";

/** The scripted model asks for the plan when asked to move, and moves on the person's yes. */
export const movingModel = (request: ModelRequest) => moveScript(request, []);

/** The same, with these secrets of the folder's .env going along. */
export const movingModelWith =
	(secrets: readonly string[]) => (request: ModelRequest) =>
		moveScript(request, secrets);

function moveScript(request: ModelRequest, secrets: readonly string[]) {
	const name =
		request.tools.find((tool) => tool.endsWith("move_to_cloud")) ??
		"move_to_cloud";
	if (request.lastUser.includes("Move this chat to the cloud")) {
		if (!request.toolsSince)
			return { tool: { name, input: { action: "plan" } } };
		planId = /planId\W+([\w-]{8,})/.exec(request.lastToolResult)?.[1] ?? "";
		return {
			text: `${PLAN_SHOWN} planId=${planId}: ${request.lastToolResult.slice(0, 160)}`,
		};
	}
	if (request.lastUser.includes(YES)) {
		if (!request.toolsSince)
			return {
				tool: {
					name,
					input: {
						action: "move",
						planId,
						includeFiles: [],
						secrets: [...secrets],
					},
				},
			};
		return { text: `${MOVED}: ${request.lastToolResult.slice(0, 160)}` };
	}
	return undefined;
}
let planId = "";

/** Clicks a side of the place toggle ("This computer" or "Cloud"). */
export async function clickPlace(app: Desktop, label: string) {
	const end = Date.now() + 20_000;
	for (;;) {
		const clicked = await app.c.eval<string>(
			`(() => {
				const radio = [...document.querySelectorAll('[data-kind=chat-place] [role=radio]')].find(e => e.textContent.trim() === ${JSON.stringify(label)});
				if (!radio) return 'no "${label}" in the toggle';
				if (radio.disabled || radio.getAttribute('aria-disabled') === 'true') return 'disabled: ' + (radio.title || radio.getAttribute('aria-label') || '');
				radio.click();
				return 'ok';
			})()`,
			false,
		);
		if (clicked === "ok") return;
		if (Date.now() > end)
			throw new Error(`The place toggle could not be clicked: ${clicked}`);
		await delay(200);
	}
}

/** Waits until `read` answers something true; the last answer either way. */
export async function eventually<T>(
	read: () => Promise<T> | T,
	what: string,
	ms = 30_000,
): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const last = await Promise.resolve(read()).catch(() => undefined as T);
		if (last) return last;
		if (Date.now() > end) throw new Error(`Never happened: ${what}`);
		await delay(100);
	}
}
