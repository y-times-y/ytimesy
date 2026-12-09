import { ChevronDown, Folder, Plus, Search } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import { projectChoices } from "#/domain/add-project";
import type { Project } from "#/domain/projects";

export function ProjectPicker({
	projects,
	selectedProject,
	onSelectProject,
	onAddProject,
	open,
	onOpenChange,
}: {
	projects: Project[];
	selectedProject?: Project;
	onSelectProject: (id: string) => void;
	/** Opens the add-project flow (folder, GitHub, new repository, several). */
	onAddProject?: () => void;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
}) {
	const listId = useId();
	const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
	const pickerOpen = open ?? uncontrolledOpen;
	function setPickerOpen(next: boolean) {
		onOpenChange?.(next);
		if (open === undefined) setUncontrolledOpen(next);
	}
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const input = useRef<HTMLInputElement>(null);
	const choices = useMemo(
		() =>
			projectChoices({
				projects,
				query,
				selectedProjectId: selectedProject?.id,
			}),
		[projects, query, selectedProject?.id],
	);
	const active = Math.min(activeIndex, Math.max(choices.length - 1, 0));
	const firstProject = !selectedProject && projects.length === 0;
	const triggerLabel =
		selectedProject?.name ||
		selectedProject?.fullName ||
		(firstProject ? FIRST_PROJECT_LABEL : CHOOSE_PROJECT_LABEL);

	function reset() {
		setQuery("");
		setActiveIndex(0);
	}
	function choose(id: string) {
		onSelectProject(id);
		setPickerOpen(false);
		reset();
	}
	function addProject() {
		setPickerOpen(false);
		reset();
		onAddProject?.();
	}

	// No project at all: the pill goes straight to adding one.
	if (firstProject && onAddProject) {
		return (
			<button
				type="button"
				className="context-select project-select"
				aria-label="Project"
				data-empty
				title={triggerLabel}
				onClick={onAddProject}
			>
				<Folder size={14} aria-hidden="true" />
				<span>{triggerLabel}</span>
				<ChevronDown className="size-3" />
			</button>
		);
	}

	return (
		<Popover
			open={pickerOpen}
			onOpenChange={(next) => {
				setPickerOpen(next);
				if (!next) reset();
			}}
		>
			<PopoverTrigger
				className="context-select project-select"
				aria-label="Project"
				// No project yet: the workspace's one call to action, drawn as a pill.
				data-empty={firstProject || undefined}
				title={triggerLabel}
			>
				<Folder size={14} aria-hidden="true" />
				<span>{triggerLabel}</span>
				<ChevronDown className="size-3" />
			</PopoverTrigger>
			<PopoverContent
				side="bottom"
				align="start"
				collisionPadding={12}
				// Always opens below the trigger and scrolls within the space there.
				avoidCollisions={false}
				className="project-picker"
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					input.current?.focus();
				}}
			>
				<label className="model-picker-search project-picker-search">
					<Search size={16} aria-hidden="true" />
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
								if (row) choose(row.project.id);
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
				<hr className="project-picker-divider" />
				<div
					id={listId}
					className="project-picker-list"
					role="listbox"
					aria-label="Projects"
				>
					{choices.map((row, index) => (
						<ProjectRow
							key={row.project.id}
							id={`${listId}-${index}`}
							name={row.name}
							owner={row.owner}
							selected={row.selected}
							active={index === active}
							onChoose={() => choose(row.project.id)}
							onHover={() => setActiveIndex(index)}
						/>
					))}
					{choices.length === 0 ? (
						<p className="project-picker-empty">
							{query.trim() ? "No projects match." : "No projects yet."}
						</p>
					) : null}
				</div>
				{onAddProject ? (
					<>
						<hr className="project-picker-divider" />
						<button
							type="button"
							className="project-picker-new"
							onClick={addProject}
						>
							<Plus size={16} aria-hidden="true" />
							New project
						</button>
					</>
				) : null}
			</PopoverContent>
		</Popover>
	);
}

/** One project: a folder icon and its name, the owner small beside it for a repository. */
export function ProjectRow({
	id,
	name,
	owner,
	selected,
	active = false,
	onChoose,
	onHover,
}: {
	id?: string;
	name: string;
	owner?: string;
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
			title={owner ? `${owner}/${name}` : name}
		>
			<Folder size={16} aria-hidden="true" />
			<span className="project-picker-name">
				<strong>{name}</strong>
				{owner ? <small>{owner}</small> : null}
			</span>
		</button>
	);
}

/** The trigger's label before the account has any project. */
export const FIRST_PROJECT_LABEL = "Add repository";

/** The trigger's label while projects exist and none is selected. */
export const CHOOSE_PROJECT_LABEL = "Choose project";
