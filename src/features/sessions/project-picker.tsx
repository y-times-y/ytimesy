import { Check, ChevronDown, Folder } from "lucide-react";
import { useId, useRef, useState } from "react";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import { projectChoices } from "#/domain/add-project";
import { type Project, projectFolderName } from "#/domain/projects";
import { AddProjectPanel } from "../projects/add-project-panel";
import { useMenuPlace } from "./menu-shift";

export function ProjectPicker({
	projects,
	selectedProject,
	onSelectProject,
	headline = false,
	...menu
}: {
	projects: Project[];
	selectedProject?: Project;
	onSelectProject: (id: string) => void;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	/** The picker shows the add-project flow (folder, GitHub, new repository, several) instead of the list. */
	adding?: boolean;
	onAddingChange?: (adding: boolean) => void;
	/** The picker is the project's name in the new chat's headline (new-chat-headline.tsx). */
	headline?: boolean;
}) {
	// With no project at all there is no list: the picker opens straight on adding one.
	const firstProject = !selectedProject && projects.length === 0;
	const title =
		selectedProject?.name ||
		selectedProject?.fullName ||
		(firstProject ? FIRST_PROJECT_LABEL : CHOOSE_PROJECT_LABEL);
	return (
		<ProjectMenu
			{...menu}
			headline={headline}
			projects={projects}
			rows={(query) =>
				projectChoices({
					projects,
					query,
					selectedProjectId: selectedProject?.id,
				}).map(({ project, name, owner, selected }) => ({
					id: project.id,
					name,
					owner,
					local: Boolean(project.localFolderId),
					selected,
				}))
			}
			onChoose={onSelectProject}
			onAdded={(project) => onSelectProject(project.id)}
			startsAdding={firstProject}
			title={title}
			label={headline && selectedProject ? projectFolderName(title) : title}
			named={Boolean(selectedProject)}
			empty={firstProject || (headline && !selectedProject)}
			aria-label="Project"
		/>
	);
}

/** One row of the project menu. */
export type ProjectMenuRow = {
	readonly id: string;
	readonly name: string;
	readonly owner?: string;
	/** A folder on this computer, among repositories. */
	readonly local?: boolean;
	readonly title?: string;
	readonly selected: boolean;
};

/**
 * The one project menu: search, the projects, and New project (every way to
 * add one) always in view under them. A cloud chat's picker and a computer's
 * folder picker (local-folder-chip.tsx) are both this.
 */
export function ProjectMenu({
	rows: rowsFor,
	onChoose,
	projects,
	onAdded,
	open,
	onOpenChange,
	adding: addingRequested,
	onAddingChange,
	startsAdding = false,
	headline = false,
	label,
	title,
	named,
	empty = false,
	"aria-label": ariaLabel,
	action,
}: {
	/** The rows matching what is typed. */
	rows: (query: string) => readonly ProjectMenuRow[];
	onChoose: (id: string) => void;
	projects: readonly Project[];
	/** A project was added from New project. */
	onAdded: (project: Project) => void;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	adding?: boolean;
	onAddingChange?: (adding: boolean) => void;
	/** Nothing to list: the menu is New project alone. */
	startsAdding?: boolean;
	headline?: boolean;
	label: string;
	title?: string;
	/** The label is a chosen project's name. */
	named: boolean;
	/** Drawn as the page's one call to action. */
	empty?: boolean;
	"aria-label": string;
	/** One more way in, above New project. */
	action?: { readonly label: string; readonly onChoose: () => void };
}) {
	const listId = useId();
	const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
	const pickerOpen = open ?? uncontrolledOpen;
	function setPickerOpen(next: boolean) {
		onOpenChange?.(next);
		if (open === undefined) setUncontrolledOpen(next);
	}
	const [uncontrolledAdding, setUncontrolledAdding] = useState(false);
	const addingProject = addingRequested ?? uncontrolledAdding;
	function setAddingProject(next: boolean) {
		onAddingChange?.(next);
		if (addingRequested === undefined) setUncontrolledAdding(next);
	}
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const input = useRef<HTMLInputElement>(null);
	const { trigger, side, shift, edges } = useMenuPlace(pickerOpen, 380);
	const choices = rowsFor(query);
	const active = Math.min(activeIndex, Math.max(choices.length - 1, 0));

	function reset() {
		setQuery("");
		setActiveIndex(0);
		setAddingProject(false);
	}
	function close() {
		setPickerOpen(false);
		reset();
	}
	function choose(id: string) {
		onChoose(id);
		close();
	}
	const showAdding = addingProject || startsAdding;

	return (
		<Popover
			open={pickerOpen}
			onOpenChange={(next) => {
				setPickerOpen(next);
				if (!next) reset();
			}}
		>
			<PopoverTrigger
				ref={trigger}
				className="context-select project-select"
				aria-label={ariaLabel}
				// No project yet: the workspace's one call to action, drawn as a pill.
				data-empty={empty || undefined}
				title={title ?? label}
			>
				{headline && named ? null : <Folder size={14} aria-hidden="true" />}
				<span>{label}</span>
				<ChevronDown className="size-3" />
			</PopoverTrigger>
			<PopoverContent
				side={side}
				align="start"
				alignOffset={shift}
				collisionPadding={edges}
				// Placed by useMenuPlace; it scrolls within the space there.
				avoidCollisions={false}
				className="project-picker project-picker-plain"
				data-adding={showAdding || undefined}
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					input.current?.focus();
				}}
			>
				{showAdding ? (
					<AddProjectPanel
						projects={projects}
						onBack={startsAdding ? undefined : () => setAddingProject(false)}
						onAdded={(project) => {
							onAdded(project);
							close();
						}}
					/>
				) : null}
				{showAdding ? null : (
					<>
						<label className="model-picker-search project-picker-search">
							<input
								ref={input}
								type="search"
								placeholder="Search projects"
								value={query}
								onChange={(event) => {
									setQuery(event.target.value);
									setActiveIndex(0);
								}}
								onKeyDown={(event) => {
									if (event.key === "ArrowDown") {
										event.preventDefault();
										setActiveIndex(Math.min(active + 1, choices.length - 1));
									} else if (event.key === "ArrowUp") {
										event.preventDefault();
										setActiveIndex(Math.max(active - 1, 0));
									} else if (event.key === "Enter") {
										event.preventDefault();
										const row = choices[active];
										if (row) choose(row.id);
									}
								}}
								aria-label="Search projects"
								role="combobox"
								aria-expanded="true"
								aria-controls={listId}
								aria-activedescendant={
									choices[active] ? `${listId}-${active}` : undefined
								}
							/>
						</label>
						<div
							id={listId}
							className="project-picker-list"
							role="listbox"
							aria-label="Projects"
						>
							{choices.map((row, index) => (
								<ProjectRow
									key={row.id}
									id={`${listId}-${index}`}
									name={row.name}
									owner={row.owner}
									local={row.local}
									title={row.title}
									selected={row.selected}
									active={index === active}
									onChoose={() => choose(row.id)}
									onHover={() => setActiveIndex(index)}
								/>
							))}
							{choices.length === 0 ? (
								<p className="project-picker-empty">
									{query.trim() ? "No projects match." : "No projects yet."}
								</p>
							) : null}
						</div>
						<hr className="project-picker-divider" />
						{action ? (
							<button
								type="button"
								className="project-picker-new"
								onClick={() => {
									close();
									action.onChoose();
								}}
							>
								{action.label}
							</button>
						) : null}
						<button
							type="button"
							className="project-picker-new"
							onClick={() => setAddingProject(true)}
						>
							New project…
						</button>
					</>
				)}
			</PopoverContent>
		</Popover>
	);
}

/** What a folder's row says where a repository's row names its owner, so the two read differently. */
export const LOCAL_FOLDER_LABEL = "This computer";

/**
 * One project: its name, and quietly at the end the owner of a repository or
 * that it is a folder on this computer. The same plain row as every other
 * menu (menu-select.tsx): words, and a check on the chosen one.
 */
export function ProjectRow({
	id,
	name,
	owner,
	local = false,
	title,
	selected,
	active = false,
	onChoose,
	onHover,
}: {
	id?: string;
	name: string;
	owner?: string;
	/** A folder on this computer (not a repository). */
	local?: boolean;
	title?: string;
	selected: boolean;
	active?: boolean;
	onChoose: () => void;
	onHover?: () => void;
}) {
	return (
		<button
			type="button"
			id={id}
			role="option"
			tabIndex={-1}
			aria-selected={selected}
			className="project-picker-choice"
			data-selected={selected ? "true" : undefined}
			data-active={active ? "true" : undefined}
			onClick={onChoose}
			onMouseMove={onHover}
			title={title ?? (owner ? `${owner}/${name}` : name)}
		>
			<span className="project-picker-name">
				<strong>{name}</strong>
				{local || owner ? (
					<small>{local ? LOCAL_FOLDER_LABEL : owner}</small>
				) : null}
			</span>
			{selected ? <Check size={12} aria-hidden="true" /> : null}
		</button>
	);
}

/** The trigger's label before the account has any project. */
export const FIRST_PROJECT_LABEL = "Add repository";

/** The trigger's label while projects exist and none is selected. */
export const CHOOSE_PROJECT_LABEL = "Choose project";
