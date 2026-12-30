import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { applyAllMigrations } from "./apply-migrations";

/**
 * An in-process Postgres with every real migration, so a test's schema cannot
 * fall behind the product's. It takes seconds: build it once per file, in
 * beforeAll with MIGRATED_DATABASE_TIMEOUT.
 */
export async function migratedDatabase({
	before,
	postgresqlconf,
}: {
	/** Stop before this migration's timestamp. */
	before?: string;
	postgresqlconf?: string[];
} = {}) {
	const db = new PGlite({ postgresqlconf });
	for (const role of ["anon", "authenticated", "service_role"])
		await db.exec(`create role ${role} nologin`);
	await applyAllMigrations(db, { before });
	return db;
}

export const MIGRATED_DATABASE_TIMEOUT = 120_000;

/** The user rows every other row belongs to. */
export async function seedUsers(db: PGlite, ...ids: string[]) {
	for (const id of ids)
		await db.query(
			`insert into auth_user(id,name,email,"emailVerified") values($1,$1,$1||'@example.com',true)`,
			[id],
		);
}

let repositoryId = 1;

/** A repository project and its ready workspace, as a user's first chat finds them. */
export async function seedProject(
	db: PGlite,
	userId: string,
	project: { id?: string; workspaceId?: string; fullName?: string } = {},
) {
	const id = project.id ?? randomUUID();
	const workspaceId = project.workspaceId ?? randomUUID();
	await db.query(
		`insert into project(id,user_id,repository_id,installation_id,full_name,branch) values($1,$2,$3,1,$4,'main')`,
		[id, userId, repositoryId++, project.fullName ?? "acme/app"],
	);
	await db.query(
		`insert into workspace(id,user_id,project_id,status) values($1,$2,$3,'ready')`,
		[workspaceId, userId, id],
	);
	return { id, workspaceId };
}

/** Chats a test inserts without saying where they live go in this project. */
export async function defaultChatProject(
	db: PGlite,
	project: { id: string; workspaceId: string },
) {
	await db.exec(
		`alter table agent_session alter project_id set default '${project.id}', alter workspace_id set default '${project.workspaceId}', alter status set default 'ready'`,
	);
}
