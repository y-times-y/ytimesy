import type { ReactNode } from "react";
import type { EnvironmentModelRequest } from "#/domain/environment-model";
import type { Project } from "../../domain/projects";
import { WorkspaceStatus } from "../projects/workspace-status";
import { BaseBranchPicker } from "./base-branch-picker";
import { ProjectPicker } from "./project-picker";

export function ProjectContext({
	projects,
	selectedProject,
	onSelectProject,
	projectPickerAdding,
	onProjectPickerAddingChange,
	projectLocked = false,
	projectPickerOpen,
	onProjectPickerOpenChange,
	repairModel,
	repairModelLabel,
	baseBranch = null,
	onBaseBranchChange,
	currentBranch,
	branchless = false,
	children,
	onComputer = false,
	pickerInHeadline = false,
}: {
	projects: Project[];
	selectedProject?: Project;
	onSelectProject: (id: string) => void;
	/** The picker shows the add-project flow. */
	projectPickerAdding?: boolean;
	onProjectPickerAddingChange?: (adding: boolean) => void;
	projectLocked?: boolean;
	/** Reruns project setup; shown on a new chat until a setup is saved. */
	onSetUpEnvironment?: () => void;
	projectPickerOpen?: boolean;
	onProjectPickerOpenChange?: (open: boolean) => void;
	repairModel?: EnvironmentModelRequest;
	repairModelLabel?: string;
	/** The branch picked for a new chat; null keeps the default. */
	baseBranch?: string | null;
	onBaseBranchChange?: (branch: string) => void;
	/** The open chat's branch, shown read-only once it has started. */
	currentBranch?: string | null;
	/** The chat has no branch of its own (Y²): neither picker nor branch. */
	branchless?: boolean;
	/** More chips for the end of the row (Where it runs). */
	children?: ReactNode;
	/**
	 * The new chat runs on a computer: its project is a folder there, so the
	 * cloud repository and branch pickers (and the cloud setup status) are not
	 * offered; the row is "Where it runs" and the folder.
	 */
	onComputer?: boolean;
	/** The project is chosen in the headline over the box (new-chat-headline.tsx); this row sits under the box. */
	pickerInHeadline?: boolean;
}) {
	return (
		<div
			className="session-context"
			// No project yet: the picker's pill sits alone, centered over the composer.
			data-empty={
				(!pickerInHeadline && !selectedProject && projects.length === 0) ||
				undefined
			}
			data-under={pickerInHeadline || undefined}
		>
			{/* A computer draft hides the picker, except while New project asks for it. */}
			{pickerInHeadline ||
			projectLocked ||
			(onComputer && !projectPickerOpen) ? null : (
				<ProjectPicker
					projects={projects}
					selectedProject={selectedProject}
					onSelectProject={onSelectProject}
					adding={projectPickerAdding}
					onAddingChange={onProjectPickerAddingChange}
					open={projectPickerOpen}
					onOpenChange={onProjectPickerOpenChange}
				/>
			)}
			{branchless || onComputer ? null : (
				<BaseBranchPicker
					project={selectedProject}
					value={baseBranch}
					onChange={(branch) => onBaseBranchChange?.(branch)}
					currentBranch={currentBranch}
					locked={projectLocked || !onBaseBranchChange}
				/>
			)}
			{/* Rerun setup lives in Settings > Environment, not in every chat. */}
			{selectedProject && !onComputer && (
				<WorkspaceStatus
					projectId={selectedProject.id}
					repairModel={repairModel}
					repairModelLabel={repairModelLabel}
				/>
			)}
			{children}
		</div>
	);
}
