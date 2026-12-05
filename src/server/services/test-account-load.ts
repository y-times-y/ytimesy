import { randomBytes, randomUUID } from "node:crypto";
import { Effect } from "effect";
import { CURRENT_LEGAL_VERSIONS } from "#/domain/legal-acceptance";
import { publicModelEndpoint } from "#/domain/model-connection";
import {
	LOAD_USERS_MAX,
	loadUserEmail,
	loadUserId,
	mintRefusal,
	normalizeCaller,
	signedSessionCookie,
	TEST_ACCOUNT_ID,
	TEST_SESSION_TTL_SECONDS,
} from "#/domain/test-account";
import { listModelConnections } from "../adapters/model-connections";
import { saveProject } from "../adapters/projects";
import { connectAnthropicEndpoint } from "./load-model-connection";
import { connectApiModels } from "./model-connections";
import { SEED_MODEL_LABEL, SEED_REPOSITORY } from "./test-account-seed";
import { type TestAccountDb, TestSessionRefused } from "./test-account";

type Settings = {
	expectedHash: string | undefined;
	authSecret: string;
	secureCookie: boolean;
	now?: () => Date;
};

/** The seed repository's project as the test account has it: ids copied, so no GitHub call per load user. */
export type LoadSourceProject = {
	repositoryId: number;
	installationId: number;
	fullName: string;
	defaultBranch: string;
	private: boolean;
	templateSnapshotId: string | null;
};

/** What seeding changes besides the user rows; replaced in tests. */
export type LoadSeedPorts = {
	sourceProject(): Promise<LoadSourceProject | null>;
	hasProject(userId: string): Promise<boolean>;
	saveProject(
		userId: string,
		source: LoadSourceProject,
	): Promise<{ id: string }>;
	readyWorkspace(
		userId: string,
		projectId: string,
		templateSnapshotId: string | null,
	): Promise<void>;
	hasModel(userId: string): Promise<boolean>;
	/** The user's first model connection's base URL, or null when it has none. */
	modelBaseUrl(userId: string): Promise<string | null>;
	/**
	 * Connects the user's model. With `baseUrl` the connection points there
	 * (and an existing one is re-pointed in place); without it, the provider's own.
	 */
	connectModel(userId: string, apiKey: string, baseUrl?: string): Promise<void>;
};

function realPorts(db: TestAccountDb): LoadSeedPorts {
	return {
		sourceProject: async () => {
			const row = (
				await db.query<{
					repository_id: string;
					installation_id: string;
					full_name: string;
					branch: string;
					template_snapshot_id: string | null;
				}>(
					`select p.repository_id::text, p.installation_id::text, p.full_name, p.branch,
					        (select w.template_snapshot_id from workspace w where w.project_id=p.id order by w.created_at desc limit 1) as template_snapshot_id
					 from project p where p.full_name=$1 and p.user_id=$2 order by p.created_at limit 1`,
					[SEED_REPOSITORY, TEST_ACCOUNT_ID],
				)
			).rows[0];
			return row
				? {
						repositoryId: Number(row.repository_id),
						installationId: Number(row.installation_id),
						fullName: row.full_name,
						defaultBranch: row.branch,
						// The seed repository is private; the project table keeps no such column.
						private: true,
						templateSnapshotId: row.template_snapshot_id,
					}
				: null;
		},
		hasProject: async (userId) =>
			(
				await db.query(
					"select 1 from project where user_id=$1 and full_name=$2 limit 1",
					[userId, SEED_REPOSITORY],
				)
			).rows.length > 0,
		saveProject: async (userId, source) =>
			saveProject(
				userId,
				{
					repositoryId: source.repositoryId,
					installationId: source.installationId,
					fullName: source.fullName,
					defaultBranch: source.defaultBranch,
					private: source.private,
				},
				source.defaultBranch,
			),
		// Ready in the insert itself: a queued row is picked up by the setup build, a
		// Freestyle machine of 16 GiB per user (40 of them filled the platform's cap).
		readyWorkspace: async (userId, projectId, templateSnapshotId) => {
			await db.query(
				`insert into workspace(id,user_id,project_id,status,template_snapshot_id)
				 values($1,$2,$3,'ready',$4)
				 on conflict(project_id) do nothing`,
				[randomUUID(), userId, projectId, templateSnapshotId],
			);
		},
		hasModel: async (userId) => (await listModelConnections(userId)).length > 0,
		modelBaseUrl: async (userId) =>
			(await listModelConnections(userId))[0]?.baseUrl ?? null,
		connectModel: async (userId, apiKey, baseUrl) => {
			if (baseUrl) {
				await connectAnthropicEndpoint(userId, {
					label: SEED_MODEL_LABEL,
					apiKey,
					baseUrl,
					id: (await listModelConnections(userId))[0]?.id,
				});
				return;
			}
			await Effect.runPromise(
				connectApiModels(userId, {
					provider: "anthropic",
					label: SEED_MODEL_LABEL,
					apiKey,
				}),
			);
		},
	};
}

/** Where a mint starts: users `from + 1` and up (default 0, every user from the first). A 400 user run mints only its own 100, not 441 sessions. */
function checkedFrom(from: unknown) {
	if (from === undefined) return 0;
	if (
		!Number.isInteger(from) ||
		(from as number) < 0 ||
		(from as number) >= LOAD_USERS_MAX
	)
		throw new Error(`from is 0 to ${LOAD_USERS_MAX - 1}.`);
	return from as number;
}

function checkedCount(count: unknown) {
	if (
		!Number.isInteger(count) ||
		(count as number) < 1 ||
		(count as number) > LOAD_USERS_MAX
	)
		throw new Error(`count is 1 to ${LOAD_USERS_MAX}.`);
	return count as number;
}

/** Finds or creates one load user, only ever a row flagged as a test account. */
async function flaggedLoadUser(db: TestAccountDb, number: number) {
	const id = loadUserId(number);
	await db.query(
		`insert into auth_user(id,name,email,"emailVerified","createdAt","updatedAt",is_test_account)
		 values($1,$2,$3,true,now(),now(),true)
		 on conflict do nothing`,
		[id, `load user ${String(number).padStart(3, "0")}`, loadUserEmail(number)],
	);
	const found = await db.query<{ id: string }>(
		"select id from auth_user where id=$1 and email=$2 and is_test_account",
		[id, loadUserEmail(number)],
	);
	if (found.rows[0]?.id !== id)
		throw new TestSessionRefused("not-a-test-account");
	await db
		.query(
			`insert into legal_acceptance(user_id,terms_version,privacy_version,source)
			 select $1,$2,$3,'signup' where not exists (select 1 from legal_acceptance where user_id=$1)`,
			[
				id,
				CURRENT_LEGAL_VERSIONS.termsVersion,
				CURRENT_LEGAL_VERSIONS.privacyVersion,
			],
		)
		.catch(() => undefined);
	return id;
}

/** A load user that already exists and is flagged; a mint never creates one. */
async function existingLoadUser(db: TestAccountDb, number: number) {
	const id = loadUserId(number);
	const found = await db.query<{ id: string }>(
		"select id from auth_user where id=$1 and email=$2 and is_test_account",
		[id, loadUserEmail(number)],
	);
	if (found.rows[0]?.id !== id)
		throw new TestSessionRefused("not-a-test-account");
	return id;
}

/**
 * An endpoint for load users' connections: https, public, no credentials, query,
 * fragment or port (the connection's own rule). It is the Anthropic API's base,
 * so it ends in /v1. Anything else is a refusal the route answers as a 400.
 */
function checkedBaseUrl(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	try {
		if (typeof value !== "string") throw new Error("not a string");
		return publicModelEndpoint(value);
	} catch {
		throw new TestSessionRefused("invalid-base-url");
	}
}

/**
 * Makes `count` load users for a load test: each a flagged test account with
 * its own project for the seed repository (ids copied from the test account's),
 * a ready workspace and a model connection made with the given API key through
 * the normal connection path (the key is sealed there and never logged).
 * Repeating it changes nothing that exists.
 *
 * With `baseUrl` (the fake model Worker, infra/fake-model) the connection points
 * there instead of Anthropic, and a user already connected somewhere else is
 * re-pointed in place with the same key; users already at that URL are left
 * alone. Without it nothing about an existing connection changes.
 */
export async function seedLoadUsers(
	db: TestAccountDb,
	input: { count: unknown; apiKey: string; baseUrl?: unknown },
	ports: LoadSeedPorts = realPorts(db),
) {
	const count = checkedCount(input.count);
	const baseUrl = checkedBaseUrl(input.baseUrl);
	const source = await ports.sourceProject();
	if (!source) throw new Error("The test account has no source project.");
	let projectsCreated = 0;
	let modelsConnected = 0;
	for (let number = 1; number <= count; number++) {
		const userId = await flaggedLoadUser(db, number);
		if (!(await ports.hasProject(userId))) {
			const project = await ports.saveProject(userId, source);
			await ports.readyWorkspace(userId, project.id, source.templateSnapshotId);
			projectsCreated++;
		}
		const connected = await ports.hasModel(userId);
		if (
			!connected ||
			(baseUrl !== undefined && (await ports.modelBaseUrl(userId)) !== baseUrl)
		) {
			await ports.connectModel(userId, input.apiKey, baseUrl);
			modelsConnected++;
		}
	}
	console.log(
		JSON.stringify({
			event: "test_session.seed_load_users",
			count,
			projectsCreated,
			modelsConnected,
			customEndpoint: baseUrl !== undefined,
		}),
	);
	return { users: count, projectsCreated, modelsConnected };
}

/**
 * A short session for each of the first `count` load users, with the same
 * capability token as the test account but not counted in its hourly mint limit
 * (one call makes many). Never for the test account itself.
 */
export async function mintLoadSessions(
	db: TestAccountDb,
	settings: Settings,
	presentedToken: string | undefined,
	input: { count: unknown; caller: unknown; from?: unknown },
) {
	const caller = normalizeCaller(input.caller);
	const refusal = mintRefusal({
		expectedHash: settings.expectedHash,
		presentedToken,
		caller,
		mintedLastHour: 0,
	});
	if (refusal) throw new TestSessionRefused(refusal);
	const count = checkedCount(input.count);
	const first = checkedFrom(input.from);
	const now = (settings.now ?? (() => new Date()))();
	const expiresAt = new Date(now.getTime() + TEST_SESSION_TTL_SECONDS * 1000);
	const minted: {
		userId: string;
		cookie: { name: string; value: string };
	}[] = [];
	for (let number = first + 1; number <= first + count; number++) {
		const userId = await existingLoadUser(db, number);
		const token = randomBytes(24).toString("base64url");
		await db.query(
			`insert into auth_session(id,"expiresAt",token,"updatedAt","userId") values($1,$2,$3,$4,$5)`,
			[randomUUID(), expiresAt, token, now, userId],
		);
		minted.push({
			userId,
			cookie: signedSessionCookie(
				token,
				settings.authSecret,
				settings.secureCookie,
			),
		});
	}
	console.log(
		JSON.stringify({
			event: "test_session.minted_load",
			caller,
			count,
			expiresAt,
		}),
	);
	return minted;
}

/** The two load actions behind one capability check (the route's entry point). */
export async function runLoadAction(
	db: TestAccountDb,
	settings: Settings,
	presentedToken: string | undefined,
	input: {
		action: "seed-load-users" | "mint-load-sessions";
		caller: unknown;
		count: unknown;
		from?: unknown;
		apiKey?: string;
		baseUrl?: unknown;
	},
	ports?: LoadSeedPorts,
) {
	const refusal = mintRefusal({
		expectedHash: settings.expectedHash,
		presentedToken,
		caller: normalizeCaller(input.caller),
		mintedLastHour: 0,
	});
	if (refusal) throw new TestSessionRefused(refusal);
	if (input.action === "mint-load-sessions")
		return mintLoadSessions(db, settings, presentedToken, input);
	if (!input.apiKey) throw new Error("apiKey is required to seed load users.");
	return seedLoadUsers(
		db,
		{ count: input.count, apiKey: input.apiKey, baseUrl: input.baseUrl },
		ports,
	);
}
