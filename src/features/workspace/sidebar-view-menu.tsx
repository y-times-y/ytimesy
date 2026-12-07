import { ArrowDownUp, Check } from "lucide-react";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import {
	isDefaultSidebarView,
	type ProjectSort,
	type SidebarView,
	type ThreadGroupBy,
	type ThreadSort,
} from "#/domain/sidebar-view";

const GROUP_BY: readonly {
	readonly value: ThreadGroupBy;
	readonly label: string;
	readonly hint: string;
}[] = [
	{
		value: "status",
		label: "Status",
		hint: "Needs you, Working, Recently finished, Settled",
	},
	{ value: "project", label: "Project", hint: "One heading per project" },
];

const THREAD_SORT: readonly {
	readonly value: ThreadSort;
	readonly label: string;
	readonly hint: string;
}[] = [
	{ value: "activity", label: "Last activity", hint: "Newest activity first" },
	{ value: "created", label: "Created", hint: "Newest thread first" },
	{ value: "name", label: "Name A to Z", hint: "By title" },
];

const PROJECT_SORT: readonly {
	readonly value: ProjectSort;
	readonly label: string;
	readonly hint: string;
}[] = [
	{
		value: "activity",
		label: "Last activity",
		hint: "The project with the newest thread first",
	},
	{
		value: "created",
		label: "Created",
		hint: "The project whose first thread is newest first",
	},
	{ value: "name", label: "Name A to Z", hint: "By project name" },
];

/**
 * The Threads header's view menu: how threads are grouped and sorted. A
 * popover of radio rows (never a native select); the choice is the page's to
 * save (project-sidebar.tsx).
 */
export function SidebarViewMenu({
	view,
	onChange,
}: {
	readonly view: SidebarView;
	readonly onChange: (next: SidebarView) => void;
}) {
	return (
		<Popover>
			<PopoverTrigger asChild>
				<button
					type="button"
					className="sidebar-view-trigger"
					aria-label="Group and sort threads"
					title="Group and sort threads"
					data-active={isDefaultSidebarView(view) ? undefined : "true"}
				>
					<ArrowDownUp size={14} strokeWidth={1.5} />
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				sideOffset={6}
				className="sidebar-view-menu"
				// The menu sits in a portal but its keys still bubble to the sidebar, where Escape closes the sidebar: keep them here.
				onKeyDown={(event) => event.stopPropagation()}
				aria-label="Group and sort threads"
			>
				<Section
					title="Group by"
					options={GROUP_BY}
					value={view.groupBy}
					onPick={(groupBy) => onChange({ ...view, groupBy })}
				/>
				<Section
					title="Thread sort"
					options={THREAD_SORT}
					value={view.threadSort}
					onPick={(threadSort) => onChange({ ...view, threadSort })}
				/>
				{view.groupBy === "project" ? (
					<Section
						title="Project sort"
						options={PROJECT_SORT}
						value={view.projectSort}
						onPick={(projectSort) => onChange({ ...view, projectSort })}
					/>
				) : null}
			</PopoverContent>
		</Popover>
	);
}

function Section<T extends string>({
	title,
	options,
	value,
	onPick,
}: {
	readonly title: string;
	readonly options: readonly {
		readonly value: T;
		readonly label: string;
		readonly hint: string;
	}[];
	readonly value: T;
	readonly onPick: (value: T) => void;
}) {
	return (
		<fieldset className="sidebar-view-section">
			<legend className="sidebar-view-heading">{title}</legend>
			{options.map((option) => (
				<button
					key={option.value}
					type="button"
					role="menuitemradio"
					aria-checked={option.value === value}
					className="sidebar-view-option"
					title={option.hint}
					onClick={() => onPick(option.value)}
				>
					<span>{option.label}</span>
					{option.value === value ? (
						<Check size={14} strokeWidth={1.5} aria-hidden="true" />
					) : null}
				</button>
			))}
		</fieldset>
	);
}
