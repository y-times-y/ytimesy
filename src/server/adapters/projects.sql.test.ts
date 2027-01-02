import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listProjects, saveFolderProject, saveProject } from "./projects";

const holder = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./database", () => ({ database: () => holder }));

let db: PGlite;
beforeEach(async () => {
	db = new PGlite();
	await db.exec(`create table project(id uuid primary key, user_id text not null,
	 repository_id bigint, installation_id bigint, full_name text not null,
	 branch text not null, name text, machine_size text, y_enabled boolean not null default false, repository_set_key text not null default '',
	 archived_at timestamptz, created_at timestamptz default now(),
	 kind text not null default 'repository', local_folder_id text,
	 unique(user_id,repository_id,repository_set_key));
	 create table project_repository(project_id uuid, repository_id bigint, installation_id bigint,
	 full_name text, branch text, position integer, folder text);
	 create table agent_session(id text primary key, user_id text, project_id uuid, chat_role text, archived_at timestamptz, created_at timestamptz default now(), execution_place text not null default 'cloud');
	 create table user_y_setting(user_id text primary key, enabled boolean not null default true);`);
	// Several Super agents (rank, name, role) on agent_session.
	await db.exec(
		readFileSync(
			"supabase/migrations/20261212120000_several_super_agents.sql",
			"utf8",
		).replace(/set local [^;]+;/g, ""),
	);
	holder.query.mockImplementation(async (sql: string, values: unknown[]) => {
		const result = await db.query(sql, values);
		return { ...result, rowCount: result.affectedRows || result.rows.length };
	});
});
afterEach(() => db.close());

const repo = (id: number, name: string) => ({
	repositoryId: id,
	installationId: 1,
	fullName: `me/${name}`,
	defaultBranch: "main",
});

it("adds a repository as a new project that the list shows", async () => {
	const saved = await saveProject("u", repo(10, "web") as never, "main");
	expect((await listProjects("u")).map((project) => project.id)).toEqual([
		saved.id,
	]);
});

it("restores a removed (archived) project when its repository is added again, so it is listed and can be selected", async () => {
	const first = await saveProject("u", repo(10, "agent-hop") as never, "main");
	await saveProject("u", repo(11, "other") as never, "main");
	await db.query("update project set archived_at=now() where id=$1", [
		first.id,
	]);
	expect((await listProjects("u")).map((p) => p.fullName)).toEqual([
		"me/other",
	]);
	const again = await saveProject("u", repo(10, "agent-hop") as never, "main");
	expect(again.id).toBe(first.id);
	expect((await listProjects("u")).map((p) => p.id)).toContain(again.id);
});

it("does not touch another user's project with the same repository", async () => {
	const mine = await saveProject("u", repo(10, "web") as never, "main");
	await db.query("update project set archived_at=now() where id=$1", [mine.id]);
	await saveProject("other", repo(10, "web") as never, "main");
	expect(await listProjects("u")).toEqual([]);
	void randomUUID;
});

it("lists each project's machine size for the thread hover card", async () => {
	const saved = await saveProject("u", repo(10, "web") as never, "main");
	await db.query("update project set machine_size='small' where id=$1", [
		saved.id,
	]);
	expect((await listProjects("u"))[0]?.machineSize).toBe("small");
});

it("lists whether each project is a Y project, with the project", async () => {
	await saveProject("u", repo(1, "plain") as never, "main");
	await saveProject("u", repo(2, "yproject") as never, "main");
	// Y² is on for a new project; a plain one is a project the person switched off.
	await db.query("update project set y_enabled=false where full_name=$1", [
		"me/plain",
	]);
	const listed = await listProjects("u");
	expect(
		Object.fromEntries(listed.map((p) => [p.fullName, p.yEnabled])),
	).toEqual({ "me/plain": false, "me/yproject": true });
});

it("lists a Y project's Super agent chat id with the project, and none for others", async () => {
	const plain = await saveProject("u", repo(1, "plain") as never, "main");
	const y = await saveProject("u", repo(2, "yproject") as never, "main");
	await db.query("update project set y_enabled=false where id=$1", [plain.id]);
	await db.query(
		`insert into agent_session(id,user_id,project_id,chat_role,archived_at) values
		 ('super-1','u',$1,'y2',null),('thread-1','u',$1,null,null),('old-super','u',$1,'y2',now()),('other-1','u',$2,'y2',null)`,
		[y.id, plain.id],
	);
	await db.query(
		"insert into agent_session(id,user_id,project_id,chat_role,execution_place) values('mac-super','u',$1,'y2','device')",
		[y.id],
	);
	const byName = Object.fromEntries(
		(await listProjects("u")).map((p) => [p.fullName, p.ySquaredId]),
	);
	// The live cloud Super agent chat of the Y project; not an archived one, not a thread.
	expect(byName["me/yproject"]).toBe("super-1");
	// Every live Super agent (the cloud one and a computer's) comes with it.
	expect(
		(await listProjects("u")).find((p) => p.fullName === "me/yproject")
			?.ySquaredIds,
	).toEqual(expect.arrayContaining(["super-1", "mac-super"]));
	// Its cloud Super agents with their names and roles: the one unnamed primary.
	expect(
		(await listProjects("u")).find((p) => p.fullName === "me/yproject")
			?.superAgents,
	).toEqual([
		{
			id: "super-1",
			projectId: y.id,
			name: null,
			role: null,
			rank: 0,
			askFirst: false,
		},
	]);
	// A plain project has none, even if a stray y2 row exists for it.
	expect(byName["me/plain"] ?? null).toBeNull();
});

it("a folder on the computer is a project with no repository, an opaque handle and no Y²", async () => {
	const folder = await saveFolderProject("u", "shop-app");
	expect(folder).toMatchObject({ name: "shop-app", repositoryId: 0 });
	expect(folder.localFolderId).toMatch(/^folder:[0-9a-f]{24}$/);
	const repo = await saveProject("u", repo10() as never, "main");
	const listed = await listProjects("u");
	expect(listed.map((project) => project.id)).toEqual([folder.id, repo.id]);
	const row = (
		await db.query(
			"select kind,y_enabled,repository_set_key from project where id=$1",
			[folder.id],
		)
	).rows[0];
	expect(row).toMatchObject({
		kind: "folder",
		y_enabled: false,
		repository_set_key: `folder:${folder.id}`,
	});
	// A repository project never carries a folder handle.
	expect("localFolderId" in listed[1]!).toBe(false);
});
const repo10 = () => repo(10, "web");

it("tells the page a Y project's Super agent was archived, so no row waits for it", async () => {
	const saved = await saveProject("u", repo(10, "web") as never, "main");
	await db.query("update project set y_enabled=true where id=$1", [saved.id]);
	const chat = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,project_id,chat_role,execution_place) values ($1,'u',$2,'y2','cloud')",
		[chat, saved.id],
	);
	const live = (await listProjects("u"))[0];
	expect(live?.ySquaredId).toBe(chat);
	expect(live?.ySquaredArchived).toBe(false);
	await db.query("update agent_session set archived_at=now() where id=$1", [
		chat,
	]);
	const archived = (await listProjects("u"))[0];
	expect(archived?.ySquaredId).toBeNull();
	expect(archived?.superAgents ?? []).toEqual([]);
	expect(archived?.ySquaredArchived).toBe(true);
});
