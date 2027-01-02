import { randomBytes, randomUUID } from "node:crypto";
import type {
	Project,
	ProjectRepository,
	RepositoryChoice,
} from "../../domain/projects";
import { database } from "./database";
import { noteProjectsChanged } from "./list-change-notes";

const projectColumns = `p.id,p.name,coalesce(p.repository_id,0)::float8 as "repositoryId",coalesce(p.installation_id,0)::float8 as "installationId",p.full_name as "fullName",p.branch,p.machine_size as "machineSize",p.y_enabled as "yEnabled",case when p.kind='folder' then p.local_folder_id end as "localFolderId",
  (select json_agg(json_strip_nulls(json_build_object('repositoryId',r.repository_id::float8,'installationId',r.installation_id::float8,'fullName',r.full_name,'branch',r.branch,'folder',r.folder)) order by r.position)
   from project_repository r where r.project_id=p.id) as repositories`;
export async function listProjects(userId: string): Promise<Project[]> {
	const result = await database().query(
		// The Super agent chat's id comes with the list (not with projectForOwner,
		// which turns and workspaces read), so the page knows it before any chat list.
		`select ${projectColumns},
		  case when p.y_enabled then (select s.id from agent_session s
		   where s.user_id=p.user_id and s.project_id=p.id and s.chat_role='y2' and s.archived_at is null
		     and s.execution_place='cloud' and s.super_agent_rank=0 limit 1) end as "ySquaredId",
		  case when p.y_enabled then (select json_agg(json_build_object('id',s.id::text,'projectId',p.id::text,
		     'name',s.super_agent_name,'role',s.super_agent_role,'rank',s.super_agent_rank,'askFirst',s.super_agent_ask_first)
		     order by s.super_agent_rank, s.created_at) from agent_session s
		   where s.user_id=p.user_id and s.project_id=p.id and s.chat_role='y2' and s.archived_at is null
		     and s.execution_place='cloud') end as "superAgents",
		  case when p.y_enabled then (select coalesce(json_agg(s.id order by s.created_at),'[]'::json) from agent_session s
		   where s.user_id=p.user_id and s.project_id=p.id and s.chat_role='y2' and s.archived_at is null) end as "ySquaredIds",
		  -- The person archived the project's first Super agent: no row waits for a new one.
		  case when p.y_enabled then (exists(select 1 from agent_session s
		   where s.user_id=p.user_id and s.project_id=p.id and s.chat_role='y2' and s.archived_at is not null
		     and s.execution_place='cloud' and s.super_agent_rank=0)
		   and not exists(select 1 from agent_session s
		   where s.user_id=p.user_id and s.project_id=p.id and s.chat_role='y2' and s.archived_at is null
		     and s.execution_place='cloud' and s.super_agent_rank=0)) end as "ySquaredArchived"
		 from project p where p.user_id=$1 and p.archived_at is null order by p.created_at`,
		[userId],
	);
	return result.rows.map(projectFromRow);
}
export async function projectForOwner(
	userId: string,
	projectId: string,
): Promise<Project | null> {
	const result = await database().query(
		`select ${projectColumns} from project p where p.id=$1 and p.user_id=$2`,
		[projectId, userId],
	);
	return result.rows[0] ? projectFromRow(result.rows[0]) : null;
}

function projectFromRow(row: Project): Project {
	// A repository project has no folder id: the field is absent, as before.
	const { localFolderId, ...rest } = row;
	const shaped = localFolderId ? row : (rest as Project);
	if (shaped.name) return shaped;
	const { name: _name, repositories, ...legacy } = shaped;
	// A renamed repository's folder is known only here.
	return repositories?.some((repository) => repository.folder)
		? { ...legacy, repositories }
		: legacy;
}

/**
 * One statement commits the project and its complete, pre-authorized
 * repository set. A new project is a Y project unless the user turned Y² off
 * for everything: its Y² (the super agent) is created when it is added
 * (services/projects.ts, \`createProjectYSquared\`).
 */
export async function saveProjectGroup(
	userId: string,
	name: string,
	repositories: ProjectRepository[],
): Promise<Project> {
	const primary = repositories[0];
	if (!primary) throw new Error("Select at least one repository.");
	const id = randomUUID();
	await database().query(
		`with saved as (
    insert into project(id,user_id,repository_id,installation_id,full_name,branch,name,repository_set_key,y_enabled)
    values($1,$2,$3,$4,$5,$6,$7,$9,coalesce((select enabled from user_y_setting where user_id=$2),true)) returning id
  ) insert into project_repository(project_id,repository_id,installation_id,full_name,branch,position)
    select saved.id,r."repositoryId",r."installationId",r."fullName",r.branch,r.position
    from saved,jsonb_to_recordset($8::jsonb) as r("repositoryId" bigint,"installationId" bigint,"fullName" text,branch text,position integer)`,
		[
			id,
			userId,
			primary.repositoryId,
			primary.installationId,
			primary.fullName,
			primary.branch,
			name,
			JSON.stringify(
				repositories.map((repo, position) => ({ ...repo, position })),
			),
			id,
		],
	);
	const project = await projectForOwner(userId, id);
	if (!project) throw new Error("Project could not be saved.");
	noteProjectsChanged(userId);
	return project;
}
/**
 * A repository is its GitHub id; its name and installation change when it is
 * renamed or moved to another owner. Saves what GitHub says now; true when
 * something changed. The folder on the machines stays (the database keeps it,
 * 20270102090000_repository_folder.sql).
 */
export async function followRepository(
	userId: string,
	projectId: string,
	saved: Pick<
		ProjectRepository,
		"repositoryId" | "installationId" | "fullName"
	>,
	current: Pick<ProjectRepository, "installationId" | "fullName">,
): Promise<boolean> {
	if (
		saved.fullName === current.fullName &&
		saved.installationId === current.installationId
	)
		return false;
	const values = [
		projectId,
		saved.repositoryId,
		current.installationId,
		current.fullName,
		userId,
	];
	await database().query(
		`update project_repository r set installation_id=$3,full_name=$4
		 from project p where p.id=r.project_id and p.id=$1 and p.user_id=$5 and r.repository_id=$2`,
		values,
	);
	await database().query(
		"update project set installation_id=$3,full_name=$4 where id=$1 and repository_id=$2 and user_id=$5",
		values,
	);
	console.info(
		JSON.stringify({
			event: "project.repository_followed",
			projectId,
			repositoryId: saved.repositoryId,
			moved: saved.installationId !== current.installationId,
		}),
	);
	noteProjectsChanged(userId);
	return true;
}
/**
 * Refreshes the GitHub access of a project's repository (installation, name,
 * branch) on the project and its repository row, and renames the project
 * when `name` is given. Used when a repository is added again.
 */
export async function refreshProjectRepository(
	userId: string,
	projectId: string,
	repository: ProjectRepository,
	name: string | null,
): Promise<Project> {
	await database().query(
		`with refreshed as (
    update project set installation_id=$3,full_name=$4,branch=$5,name=coalesce($6,name)
    where id=$1 and user_id=$7 and repository_id=$2 returning id
  ) update project_repository r set installation_id=$3,full_name=$4,branch=$5
    from refreshed where r.project_id=refreshed.id and r.repository_id=$2`,
		[
			projectId,
			repository.repositoryId,
			repository.installationId,
			repository.fullName,
			repository.branch,
			name,
			userId,
		],
	);
	const project = await projectForOwner(userId, projectId);
	if (!project)
		throw new Response("Project is not available.", { status: 404 });
	return project;
}
/**
 * A project saved on an agent's own `ytimesy/` branch (from before new
 * projects refused them) takes the repository's default, read from GitHub.
 * The new-chat picker then renders it from the first paint instead of
 * swapping once GitHub answers. Returns how many rows changed.
 */
export async function healGeneratedProjectBranches(
	userId: string,
	repositoryId: number,
	defaultBranch: string,
): Promise<number> {
	const result = await database().query(
		`with healed as (
    update project_repository r set branch=$3
    from project p
    where r.project_id=p.id and p.user_id=$1 and r.repository_id=$2
      and (r.branch='ytimesy' or r.branch like 'ytimesy/%')
    returning r.project_id
  ) update project set branch=$3
    where user_id=$1 and repository_id=$2 and (branch='ytimesy' or branch like 'ytimesy/%')`,
		[userId, repositoryId, defaultBranch],
	);
	return result.rowCount ?? 0;
}
export async function projectForRepository(
	userId: string,
	repositoryId: number,
): Promise<Project | null> {
	const result = await database().query(
		'select id,repository_id::float8 as "repositoryId",installation_id::float8 as "installationId",full_name as "fullName",branch from project where user_id=$1 and repository_id=$2 and repository_set_key=\'\'',
		[userId, repositoryId],
	);
	return result.rows[0] ?? null;
}
/**
 * A folder on the user's computer as a project: no repository, no workspace,
 * no Y². `localFolderId` is a random opaque handle; the path stays on the
 * computer. The page keeps the folder-to-project
 * mapping. Migration 20261205000000.
 */
export async function saveFolderProject(
	userId: string,
	name: string,
): Promise<Project> {
	const id = randomUUID();
	await database().query(
		`insert into project(id,user_id,full_name,branch,name,kind,local_folder_id,repository_set_key,y_enabled)
		 values($1,$2,$3,'',$3,'folder',$4,$5,false)`,
		[
			id,
			userId,
			name,
			`folder:${randomBytes(12).toString("hex")}`,
			`folder:${id}`,
		],
	);
	const project = await projectForOwner(userId, id);
	if (!project) throw new Error("Project could not be saved.");
	noteProjectsChanged(userId);
	return project;
}

/**
 * Connects a repository as a project. A repository the person removed before
 * (an archived project) is restored, chats and all: saving it again returns the
 * same project, which then shows in the project list (it was left archived, so
 * the list hid it and the composer fell back to the first project).
 */
export async function saveProject(
	userId: string,
	repository: RepositoryChoice,
	branch: string,
): Promise<Project> {
	const result = await database().query(
		'insert into project(id,user_id,repository_id,installation_id,full_name,branch,y_enabled) values($1,$2,$3,$4,$5,$6,coalesce((select enabled from user_y_setting where user_id=$2),true)) on conflict(user_id,repository_id,repository_set_key) do update set installation_id=excluded.installation_id,full_name=excluded.full_name,branch=excluded.branch,archived_at=null returning id,repository_id::float8 as "repositoryId",installation_id::float8 as "installationId",full_name as "fullName",branch',
		[
			randomUUID(),
			userId,
			repository.repositoryId,
			repository.installationId,
			repository.fullName,
			branch,
		],
	);
	noteProjectsChanged(userId);
	return result.rows[0];
}

export async function deleteProjectForOwner(userId: string, projectId: string) {
	const result = await database().query(
		"delete from project where id=$1 and user_id=$2 returning id",
		[projectId, userId],
	);
	if (!result.rows[0])
		throw new Response("Project is not available.", { status: 403 });
	noteProjectsChanged(userId);
}
