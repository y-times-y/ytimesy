import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkoutFolder, repositoriesForProject } from "../../domain/projects";
import {
	followRepository,
	projectForOwner,
	saveProject,
	saveProjectGroup,
} from "./projects";

const holder = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./database", () => ({ database: () => holder }));

const migration = (name: string) =>
	readFileSync(`supabase/migrations/${name}`, "utf8").replace(
		/set local [^;]+;/g,
		"",
	);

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
	 full_name text not null, branch text, position integer, primary key(project_id,repository_id));
	 create table user_y_setting(user_id text primary key, enabled boolean not null default true);`);
	const environments = migration("20260927210000_project_environments.sql");
	const start = environments.indexOf(
		"create function public.sync_primary_project_repository",
	);
	const end = environments.indexOf("create table public.environment_build");
	await db.exec(environments.slice(start, end));
	await db.exec(migration("20270102150000_repository_folder.sql"));
	holder.query.mockImplementation(async (sql: string, values: unknown[]) => {
		const result = await db.query(sql, values);
		return { ...result, rowCount: result.affectedRows || result.rows.length };
	});
});
afterEach(() => db.close());

const repo = (id: number, fullName: string, installationId = 1) => ({
	repositoryId: id,
	installationId,
	fullName,
	branch: "main",
});
const reload = async (id: string) => {
	const project = await projectForOwner("u", id);
	if (!project) throw new Error("missing");
	return project;
};

it("follows a renamed repository by its id and keeps its folder on the machines", async () => {
	const saved = await saveProject("u", repo(10, "me/web") as never, "main");
	expect(repositoriesForProject(saved).map(checkoutFolder)).toEqual(["web"]);
	await followRepository("u", saved.id, repo(10, "me/web"), {
		...repo(10, "me/site"),
	});
	const renamed = await reload(saved.id);
	expect(renamed.fullName).toBe("me/site");
	expect(repositoriesForProject(renamed)[0]?.fullName).toBe("me/site");
	expect(repositoriesForProject(renamed).map(checkoutFolder)).toEqual(["web"]);
	// Renamed a second time: still the folder the machines have.
	await followRepository("u", saved.id, repo(10, "me/site"), {
		...repo(10, "me/shop"),
	});
	const again = await reload(saved.id);
	expect(again.fullName).toBe("me/shop");
	expect(repositoriesForProject(again).map(checkoutFolder)).toEqual(["web"]);
});

it("follows a repository moved to another owner, with that owner's installation", async () => {
	const saved = await saveProject("u", repo(10, "me/web") as never, "main");
	await followRepository("u", saved.id, repo(10, "me/web"), {
		...repo(10, "team/web", 7),
	});
	const moved = await reload(saved.id);
	expect(moved.fullName).toBe("team/web");
	expect(moved.installationId).toBe(7);
	expect(repositoriesForProject(moved)[0]).toMatchObject({
		fullName: "team/web",
		installationId: 7,
	});
	expect(repositoriesForProject(moved)[0]?.folder).toBeUndefined();
});

it("renames only that repository of a project with several", async () => {
	const saved = await saveProjectGroup("u", "App", [
		repo(1, "org/web"),
		repo(2, "org/api"),
	]);
	await followRepository("u", saved.id, repo(2, "org/api"), {
		...repo(2, "org/server"),
	});
	const project = await reload(saved.id);
	expect(project.fullName).toBe("org/web");
	expect(
		repositoriesForProject(project).map((item) => [
			item.fullName,
			checkoutFolder(item),
		]),
	).toEqual([
		["org/web", "web"],
		["org/server", "api"],
	]);
});

it("writes nothing when the name is the same, and never touches another person's project", async () => {
	const mine = await saveProject("u", repo(10, "me/web") as never, "main");
	holder.query.mockClear();
	expect(
		await followRepository("u", mine.id, repo(10, "me/web"), {
			...repo(10, "me/web"),
		}),
	).toBe(false);
	expect(holder.query).not.toHaveBeenCalled();
	await followRepository("other", mine.id, repo(10, "me/web"), {
		...repo(10, "me/site"),
	});
	expect((await reload(mine.id)).fullName).toBe("me/web");
});
