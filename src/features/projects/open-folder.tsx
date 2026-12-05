import "./open-folder.css";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { FolderOpen } from "lucide-react";
import { toast } from "sonner";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	FOLDER_PROJECTS_KEY,
	folderProjectName,
	projectForFolder,
	readFolderProjects,
	withFolderProject,
} from "#/domain/folder-project";
import type { Project } from "#/domain/projects";
import { refreshAfterProjectAdded } from "../workspace/live-freshness";
import { addFolderProjectFn } from "./folder-project.fn";

function saveFolderProjects(map: Readonly<Record<string, string>>) {
	try {
		localStorage.setItem(FOLDER_PROJECTS_KEY, JSON.stringify(map));
	} catch {
		// Without storage the folder is found again by its name.
	}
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
			const map = readFolderProjects();
			const known = projectForFolder(map, picked.folder);
			// The page may not hold the list (the add-project page): the cache has it.
			const list =
				projects.length > 0
					? projects
					: (queryClient.getQueryData<readonly Project[]>(["projects"]) ?? []);
			const existing = known
				? list.find((project) => project.id === known)
				: undefined;
			if (existing) return existing;
			const project = (await addFolderProject({
				data: { name: folderProjectName(picked.folder) },
			})) as Project;
			saveFolderProjects(withFolderProject(map, picked.folder, project.id));
			return project;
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
