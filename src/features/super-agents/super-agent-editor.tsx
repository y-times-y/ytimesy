import { useQueryClient } from "@tanstack/react-query";
import {
	ArrowDown,
	ArrowUp,
	Plus,
	SlidersHorizontal,
	Trash2,
} from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { MenuSelect } from "#/components/ui/menu-select";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import { Switch } from "#/components/ui/switch";
import { desktopBridge } from "#/domain/desktop-bridge";
import { isLocalProjectId } from "#/domain/local-chat-reads";
import {
	isPrimarySuperAgent,
	SUPER_AGENT_NAME_LIMIT,
	SUPER_AGENT_ROLE_LIMIT,
	type SuperAgent,
	type SuperAgentAnswer,
	type SuperAgentChange,
} from "#/domain/super-agents";
import { LOCAL_PROJECTS_KEY } from "#/features/local-devices/use-local-projects";
import { changeSuperAgentFn } from "./super-agents.fn";
import "./super-agents.css";

const ICON = { size: 14, strokeWidth: 1.5 } as const;

/** A project of this computer asks the app; a cloud project asks the server. */
export async function applySuperAgentChange(
	projectId: string,
	change: SuperAgentChange,
): Promise<SuperAgentAnswer> {
	if (isLocalProjectId(projectId)) {
		const ask = desktopBridge()?.chats?.superAgent;
		if (!ask)
			return { ok: false, message: "Update the app to add Super agents." };
		return ask(change);
	}
	return changeSuperAgentFn({ data: change });
}

function useSuperAgentChange(projectId: string) {
	const queryClient = useQueryClient();
	const [busy, setBusy] = useState(false);
	return {
		busy,
		run: async (change: SuperAgentChange) => {
			setBusy(true);
			try {
				const answer = await applySuperAgentChange(projectId, change);
				if (!answer.ok) {
					toast.error(answer.message);
					return false;
				}
				await Promise.all([
					queryClient.invalidateQueries({ queryKey: ["projects"] }),
					queryClient.invalidateQueries({ queryKey: LOCAL_PROJECTS_KEY }),
					queryClient.invalidateQueries({ queryKey: ["agent-sessions"] }),
				]);
				return true;
			} catch {
				toast.error("Could not save the Super agent.");
				return false;
			} finally {
				setBusy(false);
			}
		},
	};
}

function Fields(props: {
	readonly name: string;
	readonly role: string;
	readonly onName: (value: string) => void;
	readonly onRole: (value: string) => void;
	readonly namePlaceholder: string;
}) {
	return (
		<>
			<label className="super-agent-field">
				<span>Name</span>
				<input
					name="super-agent-name"
					value={props.name}
					maxLength={SUPER_AGENT_NAME_LIMIT}
					placeholder={props.namePlaceholder}
					autoComplete="off"
					onChange={(event) => props.onName(event.target.value)}
				/>
			</label>
			<label className="super-agent-field">
				<span>Role</span>
				<input
					name="super-agent-role"
					value={props.role}
					maxLength={SUPER_AGENT_ROLE_LIMIT}
					placeholder="research, release notes…"
					autoComplete="off"
					onChange={(event) => props.onRole(event.target.value)}
				/>
			</label>
		</>
	);
}

/** "+" in the Super agent section: the project is chosen here, then a name and a role. */
export function AddSuperAgentButton(props: {
	readonly projects: readonly { readonly id: string; readonly name: string }[];
}) {
	const [open, setOpen] = useState(false);
	if (!props.projects.length) return null;
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					className="super-agent-add"
					aria-label="Add a Super agent"
					title="Add a Super agent"
				>
					<Plus {...ICON} aria-hidden="true" />
				</button>
			</PopoverTrigger>
			<PopoverContent align="end" className="super-agent-popover">
				{/* Mounted only while open: the first paint needs no query client. */}
				<AddForm projects={props.projects} onDone={() => setOpen(false)} />
			</PopoverContent>
		</Popover>
	);
}

export function AddForm(props: {
	readonly projects: readonly { readonly id: string; readonly name: string }[];
	readonly onDone: () => void;
}) {
	const [projectId, setProjectId] = useState("");
	const [name, setName] = useState("");
	const [role, setRole] = useState("");
	const change = useSuperAgentChange(projectId);
	async function submit(event: FormEvent) {
		event.preventDefault();
		if (!projectId || !name.trim()) return;
		const done = await change.run({
			action: "add",
			projectId,
			name: name.trim(),
			...(role.trim() ? { role: role.trim() } : {}),
		});
		if (done) props.onDone();
	}
	return (
		<form className="super-agent-form" onSubmit={submit}>
			<p className="super-agent-form-title">New Super agent</p>
			<div className="super-agent-field">
				<span>Project</span>
				<MenuSelect
					name="super-agent-project"
					aria-label="Project"
					className="super-agent-picker"
					menuClassName="super-agent-picker-menu"
					value={projectId}
					onValueChange={setProjectId}
					placeholder="Choose a project"
					options={props.projects.map((project) => ({
						value: project.id,
						label: project.name,
					}))}
				/>
			</div>
			<Fields
				name={name}
				role={role}
				onName={setName}
				onRole={setRole}
				namePlaceholder="Scout"
			/>
			<button
				type="submit"
				className="super-agent-save"
				disabled={change.busy || !projectId || !name.trim()}
			>
				Add
			</button>
		</form>
	);
}

type SettingsProps = {
	readonly agent: SuperAgent;
	readonly projectName: string;
	/** Its place among the added ones, for the move buttons. */
	readonly canMoveUp: boolean;
	readonly canMoveDown: boolean;
};

/** One Super agent's settings: name, role, Ask me first, order, remove. */
export function SuperAgentSettingsButton(props: SettingsProps) {
	const [open, setOpen] = useState(false);
	const label = props.agent.name ?? props.projectName;
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					className="super-agent-settings"
					aria-label={`Settings of ${label}`}
					title="Super agent settings"
					onClick={(event) => event.stopPropagation()}
				>
					<SlidersHorizontal {...ICON} aria-hidden="true" />
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				className="super-agent-popover"
				data-agent-id={props.agent.id}
			>
				<SettingsForm {...props} label={label} onDone={() => setOpen(false)} />
			</PopoverContent>
		</Popover>
	);
}

function SettingsForm(
	props: SettingsProps & {
		readonly label: string;
		readonly onDone: () => void;
	},
) {
	const { agent } = props;
	const primary = isPrimarySuperAgent(agent);
	const [name, setName] = useState(agent.name ?? "");
	const [role, setRole] = useState(agent.role ?? "");
	const [askFirst, setAskFirst] = useState(agent.askFirst);
	const change = useSuperAgentChange(agent.projectId);
	async function submit(event: FormEvent) {
		event.preventDefault();
		const patch = {
			...(name.trim() && name.trim() !== (agent.name ?? "")
				? { name: name.trim() }
				: {}),
			...(role.trim() !== (agent.role ?? "") ? { role: role.trim() } : {}),
		};
		if (!Object.keys(patch).length) {
			props.onDone();
			return;
		}
		if (await change.run({ action: "update", id: agent.id, ...patch }))
			props.onDone();
	}
	return (
		<form className="super-agent-form" onSubmit={submit}>
			<Fields
				name={name}
				role={role}
				onName={setName}
				onRole={setRole}
				namePlaceholder={props.projectName}
			/>
			<div
				className="super-agent-switch"
				title="When on, it messages other agents only when you ask it to"
			>
				<span id={`ask-first-${agent.id}`}>Ask me first</span>
				<Switch
					size="sm"
					aria-labelledby={`ask-first-${agent.id}`}
					checked={askFirst}
					disabled={change.busy}
					onCheckedChange={async (checked) => {
						setAskFirst(checked);
						if (
							!(await change.run({
								action: "update",
								id: agent.id,
								askFirst: checked,
							}))
						)
							setAskFirst(!checked);
					}}
				/>
			</div>
			<div className="super-agent-actions">
				{primary ? null : (
					<>
						<button
							type="button"
							className="super-agent-icon"
							aria-label="Move up"
							title="Move up"
							disabled={change.busy || !props.canMoveUp}
							onClick={() =>
								void change.run({
									action: "move",
									id: agent.id,
									direction: "up",
								})
							}
						>
							<ArrowUp {...ICON} aria-hidden="true" />
						</button>
						<button
							type="button"
							className="super-agent-icon"
							aria-label="Move down"
							title="Move down"
							disabled={change.busy || !props.canMoveDown}
							onClick={() =>
								void change.run({
									action: "move",
									id: agent.id,
									direction: "down",
								})
							}
						>
							<ArrowDown {...ICON} aria-hidden="true" />
						</button>
						<button
							type="button"
							className="super-agent-icon super-agent-remove"
							aria-label={`Remove ${props.label}`}
							title="Remove this Super agent"
							disabled={change.busy}
							onClick={async () => {
								if (await change.run({ action: "remove", id: agent.id }))
									props.onDone();
							}}
						>
							<Trash2 {...ICON} aria-hidden="true" />
						</button>
					</>
				)}
				<button
					type="submit"
					className="super-agent-save"
					disabled={change.busy}
				>
					Save
				</button>
			</div>
		</form>
	);
}
