import "./open-folder.css";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	ensureFolderProject,
	FOLDER_PROJECTS_EVENT,
	FOLDER_PROJECTS_KEY,
	type FolderProjects,
	openImportedFolderAsProject,
	readFolderProjects,
} from "#/domain/folder-project";
import type { Project } from "#/domain/projects";
import { refreshAfterProjectAdded } from "../workspace/live-freshness";
import { requestJson } from "./api";
import { addFolderProjectFn } from "./folder-project.fn";

function saveFolderProjects(map: Readonly<Record<string, string>>) {
	try {
		localStorage.setItem(FOLDER_PROJECTS_KEY, JSON.stringify(map));
		window.dispatchEvent(new Event(FOLDER_PROJECTS_EVENT));
	} catch {
		// Without storage the folder is found again by its name.
	}
}

/**
 * The project of a folder this computer already allows, made when there is
 * none yet (the folder flow without the dialog): an imported chat's first
 * message takes it so the chat has a real project. Resolves to the project id.
 */
export function useEnsureFolderProject() {
	const addFolderProject = useServerFn(addFolderProjectFn);
	const queryClient = useQueryClient();
	return async (folder: string): Promise<string> => {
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
		// (workspace-status.tsx); an imported chat's folder project is not selected.
		const workspace = await requestJson<unknown | null>(
			`/api/workspaces?projectId=${projectId}`,
		);
		if (!workspace) await requestJson("/api/workspaces", { projectId });
		await refreshAfterProjectAdded(queryClient);
		return projectId;
	};
}

/**
 * The folder-to-project map this computer keeps, as state (empty on the first
 * render, so the server's markup and the first client render agree; read right
 * after, and again when a folder becomes a project).
 */
export function useFolderProjectMap(): FolderProjects {
	const [map, setMap] = useState<FolderProjects>({});
	useEffect(() => {
		const read = () => setMap(readFolderProjects());
		read();
		window.addEventListener(FOLDER_PROJECTS_EVENT, read);
		window.addEventListener("storage", read);
		return () => {
			window.removeEventListener(FOLDER_PROJECTS_EVENT, read);
			window.removeEventListener("storage", read);
		};
	}, []);
	return map;
}

/**
 * "Open as project" on an imported folder: the app allows the folder by one of
 * its imported chats, then the folder's project is made (the same step an
 * imported chat's first message takes). Resolves to the project id, or null
 * after saying why in a toast.
 */
export function useOpenImportedFolder() {
	const ensure = useEnsureFolderProject();
	const queryClient = useQueryClient();
	return async (input: {
		readonly folder: string;
		readonly chatId: string;
	}): Promise<string | null> => {
		const local = desktopBridge()?.local;
		const allowChatFolder = local?.allowChatFolder;
		const result = await openImportedFolderAsProject({
			...input,
			allow: allowChatFolder
				? async (chatId) => {
						const allowed = await allowChatFolder.call(local, chatId);
						return allowed.ok
							? { ok: true }
							: { ok: false, message: allowed.message };
					}
				: null,
			ensure,
		});
		if (!result.ok) {
			toast.error(result.message);
			return null;
		}
		void queryClient.invalidateQueries({ queryKey: ["local-allowed-folders"] });
		return result.projectId;
	};
}

/**
 * "Open a folder on this computer": the native folder dialog, then a project
 * for it (no GitHub), selected. A folder opened before is found again by the
 * map this computer keeps, so it is never added twice.
 */
export function useOpenFolder(
	projects: readonly Project[],
	onOpened: (project: Project) => void,
) {
	const addFolderProject = useServerFn(addFolderProjectFn);
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: async (): Promise<Project | null> => {
			const local = desktopBridge()?.local;
			if (!local) return null;
			const picked = await local.addFolder().catch(() => null);
			if (picked?.access) toast.error(picked.access.message);
			if (!picked?.folder) return null;
			// The page may not hold the list (the add-project page): the cache has it.
			const list =
				projects.length > 0
					? projects
					: (queryClient.getQueryData<readonly Project[]>(["projects"]) ?? []);
			let created: Project | undefined;
			const { projectId, map } = await ensureFolderProject({
				folder: picked.folder,
				map: readFolderProjects(),
				exists: (id) => list.some((project) => project.id === id),
				create: async (name) => {
					created = (await addFolderProject({ data: { name } })) as Project;
					return created;
				},
			});
			if (created) saveFolderProjects(map);
			return (
				created ?? list.find((project) => project.id === projectId) ?? null
			);
		},
		onSuccess: async (project) => {
			if (!project) return;
			await refreshAfterProjectAdded(queryClient);
			onOpened(project);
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
