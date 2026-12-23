import "./open-folder.css";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { FolderOpen } from "lucide-react";
import { toast } from "sonner";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	ensureFolderProject,
	FOLDER_PROJECTS_KEY,
	readFolderProjects,
} from "#/domain/folder-project";
import { localOnlyActive } from "#/domain/local-first-active";
import {
	localProjectToProject,
	openLocalProject,
} from "#/domain/local-projects";
import type { Project } from "#/domain/projects";
import { LOCAL_PROJECTS_KEY } from "../local-devices/use-local-projects";
import { refreshAfterProjectAdded } from "../workspace/live-freshness";
import { requestJson } from "./api";
import { addFolderProjectFn } from "./folder-project.fn";
import { stillHere } from "./still-here";

function saveFolderProjects(map: Readonly<Record<string, string>>) {
	try {
		localStorage.setItem(FOLDER_PROJECTS_KEY, JSON.stringify(map));
	} catch {
		// Without storage the folder is found again by its name.
	}
}

/**
 * The project of a folder this computer already allows, made when there is
 * none yet (the folder flow without the dialog): a local-only chat's first
 * message takes it so the chat has a real project. Resolves to the project id.
 */
export function useEnsureFolderProject() {
	const addFolderProject = useServerFn(addFolderProjectFn);
	const queryClient = useQueryClient();
	return async (folder: string): Promise<string> => {
		// Local-only mode: the folder's project is the app's own; the server hears of nothing.
		if (localOnlyActive()) {
			// A chat's first message makes it, with its Super agent like any project.
			const entry = await openLocalProject(desktopBridge()?.chats, folder);
			if (!entry) throw new Error("The app could not open this folder.");
			await queryClient.invalidateQueries({ queryKey: LOCAL_PROJECTS_KEY });
			return entry.id;
		}
		const list = queryClient.getQueryData<readonly Project[]>(["projects"]);
		const { projectId, map } = await ensureFolderProject({
			folder,
			map: readFolderProjects(),
			exists: list ? (id) => list.some((project) => project.id === id) : null,
			create: (name) =>
				addFolderProject({ data: { name } }) as Promise<Project>,
		});
		saveFolderProjects(map);
		// A chat needs the project's workspace record. Selecting a project makes it
		// (workspace-status.tsx); a local-only chat's folder project is not selected.
		const workspace = await requestJson<unknown | null>(
			`/api/workspaces?projectId=${projectId}`,
		);
		if (!workspace) await requestJson("/api/workspaces", { projectId });
		await refreshAfterProjectAdded(queryClient);
		return projectId;
	};
}

/**
 * "Open a folder on this computer": the native folder dialog, then a project
 * for it (no GitHub), selected. A folder opened before is found again by the
 * map this computer keeps, so it is never added twice.
 */
/**
 * The project of a folder this computer already allows: in local-only mode
 * the app's own store holds it (the server hears of nothing); otherwise a
 * server project named after the folder, made once and remembered here.
 */
export function useProjectForFolder(
	projects: readonly Project[],
	options: { readonly superAgent?: false } = {},
) {
	const addFolderProject = useServerFn(addFolderProjectFn);
	const queryClient = useQueryClient();
	return async (folder: string): Promise<Project | null> => {
		if (localOnlyActive()) {
			const entry = await openLocalProject(
				desktopBridge()?.chats,
				folder,
				options.superAgent === false ? { y2: false } : {},
			);
			if (!entry) throw new Error("The app could not open this folder.");
			await queryClient.invalidateQueries({ queryKey: LOCAL_PROJECTS_KEY });
			return localProjectToProject(entry);
		}
		// The page may not hold the list (the add-project page): the cache has it.
		const list =
			projects.length > 0
				? projects
				: (queryClient.getQueryData<readonly Project[]>(["projects"]) ?? []);
		let created: Project | undefined;
		const { projectId, map } = await ensureFolderProject({
			folder,
			map: readFolderProjects(),
			exists: (id) => list.some((project) => project.id === id),
			create: async (name) => {
				created = (await addFolderProject({ data: { name } })) as Project;
				return created;
			},
		});
		if (created) saveFolderProjects(map);
		return created ?? list.find((project) => project.id === projectId) ?? null;
	};
}

export function useOpenFolder(
	projects: readonly Project[],
	onOpened: (project: Project) => void,
) {
	const projectForFolder = useProjectForFolder(projects);
	const queryClient = useQueryClient();
	return useMutation({
		onMutate: () => stillHere(),
		mutationFn: async (): Promise<Project | null> => {
			const local = desktopBridge()?.local;
			if (!local) return null;
			const picked = await local.addFolder().catch(() => null);
			if (picked?.access) toast.error(picked.access.message);
			if (!picked?.folder) return null;
			return projectForFolder(picked.folder);
		},
		onSuccess: async (project, _input, here) => {
			if (!project) return;
			await refreshAfterProjectAdded(queryClient);
			// Its rows show before this: a chat opened from them stays open.
			if (here()) onOpened(project);
		},
	});
}

/**
 * The button: shown only in the desktop app (`html[data-desktop]`, set before
 * the first paint, so the server's render and the first client render agree).
 */
export function OpenFolderButton({
	projects,
	onOpened,
	className,
}: {
	readonly projects: readonly Project[];
	readonly onOpened: (project: Project) => void;
	readonly className?: string;
}) {
	const open = useOpenFolder(projects, onOpened);
	return (
		<>
			<button
				type="button"
				className={`open-folder ${className ?? ""}`.trim()}
				disabled={open.isPending}
				title="Chat in a folder on this computer. Nothing needs GitHub."
				onClick={() => open.mutate()}
			>
				<FolderOpen size={16} aria-hidden="true" />
				{open.isPending ? "Opening…" : "Open a folder on this computer"}
			</button>
			{open.error ? (
				<p className="open-folder-error" role="alert">
					{open.error.message}
				</p>
			) : null}
		</>
	);
}
