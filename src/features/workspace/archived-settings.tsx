import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Folder, MessageSquare } from "lucide-react";
import { useState } from "react";
import { type ArchivedItem, archiveDaysLeft } from "#/domain/archive";
import { type SuperAgent, superAgentLabel } from "#/domain/super-agents";
import { shownError } from "#/lib/shown-error";
import {
	LOCAL_PROJECTS_KEY,
	useLocalProjects,
} from "../local-devices/use-local-projects";
import {
	deleteArchivedFn,
	listArchivedFn,
	restoreArchivedFn,
} from "../projects/project.fn";
import { applySuperAgentChange } from "../super-agents/super-agent-editor";
import { SettingsProblem } from "./settings-problem";

const ARCHIVED_KEY = ["archived"] as const;

/** Settings > Archived: restore an archived chat or project, or delete it for good. */
export function ArchivedSettings() {
	const list = useServerFn(listArchivedFn);
	const archived = useQuery({ queryKey: ARCHIVED_KEY, queryFn: () => list() });
	// This computer's own: the server has no record of them, so they stay until restored.
	const onComputer = useLocalProjects().flatMap((project) =>
		(project.archivedSuperAgents ?? []).map((agent) => ({
			agent,
			projectName: project.name,
		})),
	);
	return (
		<section className="settings-section">
			<header className="settings-section-head">
				<div>
					<h3>Archived</h3>
					<p title="Archived chats and projects are deleted for good after 30 days.">
						Restore within 30 days.
					</p>
				</div>
			</header>
			{onComputer.length ? (
				<ul className="settings-group">
					{onComputer.map(({ agent, projectName }) => (
						<ArchivedSuperAgentRow
							key={agent.id}
							agent={agent}
							projectName={projectName}
						/>
					))}
				</ul>
			) : null}
			{archived.isPending ? (
				<p className="settings-copy">Loading…</p>
			) : archived.error ? (
				<SettingsProblem
					error={archived.error}
					onRetry={() => void archived.refetch()}
				/>
			) : archived.data.length === 0 ? (
				onComputer.length ? null : (
					<p className="settings-copy">Nothing archived.</p>
				)
			) : (
				<ul className="settings-group">
					{archived.data.map((item) => (
						<ArchivedRow key={`${item.kind}:${item.id}`} item={item} />
					))}
				</ul>
			)}
		</section>
	);
}

/** A Super agent of a project on this computer: kept there, with no deadline. */
function ArchivedSuperAgentRow({
	agent,
	projectName,
}: {
	agent: SuperAgent;
	projectName: string;
}) {
	const queryClient = useQueryClient();
	const restoring = useMutation({
		mutationFn: async () => {
			const answer = await applySuperAgentChange(agent.projectId, {
				action: "restore",
				id: agent.id,
			});
			if (!answer.ok) throw new Error(answer.message);
		},
		onSuccess: () =>
			Promise.all(
				[LOCAL_PROJECTS_KEY, ["projects"], ["agent-sessions"]].map((queryKey) =>
					queryClient.invalidateQueries({ queryKey }),
				),
			),
	});
	return (
		<li className="settings-row">
			<div className="settings-row-main">
				<span className="settings-row-icon">
					<MessageSquare size={16} />
				</span>
				<div className="settings-row-text">
					<span className="settings-row-title">
						{superAgentLabel(agent, projectName)}
					</span>
					<span className="settings-row-meta">Super agent · This computer</span>
				</div>
			</div>
			<div className="settings-row-actions">
				<button
					type="button"
					className="settings-secondary"
					disabled={restoring.isPending}
					onClick={() => restoring.mutate()}
				>
					{restoring.isPending ? "Restoring…" : "Restore"}
				</button>
			</div>
			{restoring.error ? (
				<p role="alert" className="settings-row-meta">
					{shownError(restoring.error)}
				</p>
			) : null}
		</li>
	);
}

function ArchivedRow({ item }: { item: ArchivedItem }) {
	const queryClient = useQueryClient();
	const restore = useServerFn(restoreArchivedFn);
	const remove = useServerFn(deleteArchivedFn);
	const [confirming, setConfirming] = useState(false);
	const done = async () => {
		await Promise.all(
			[ARCHIVED_KEY, ["projects"], ["agent-sessions"]].map((queryKey) =>
				queryClient.invalidateQueries({ queryKey }),
			),
		);
	};
	const input = { kind: item.kind, id: item.id, projectId: item.projectId };
	const restoring = useMutation({
		mutationFn: () => restore({ data: input }),
		onSuccess: done,
	});
	const deleting = useMutation({
		mutationFn: () => remove({ data: input }),
		onSuccess: done,
	});
	const busy = restoring.isPending || deleting.isPending;
	const days = archiveDaysLeft(item.archivedAt, Date.now());
	const Icon = item.kind === "project" ? Folder : MessageSquare;
	return (
		<li className="settings-row">
			<div className="settings-row-main">
				<span className="settings-row-icon">
					<Icon size={16} />
				</span>
				<div className="settings-row-text">
					<span className="settings-row-title">{item.title}</span>
					<span className="settings-row-meta">
						{item.kind === "project" ? "Project" : item.projectName}
						{" · "}
						{days === 0
							? "Deleted today"
							: `${days} ${days === 1 ? "day" : "days"} left`}
					</span>
				</div>
			</div>
			<div className="settings-row-actions">
				{confirming ? (
					<>
						<button
							type="button"
							className="settings-secondary"
							disabled={busy}
							onClick={() => setConfirming(false)}
						>
							Cancel
						</button>
						<button
							type="button"
							className="settings-danger"
							disabled={busy}
							onClick={() => deleting.mutate()}
						>
							{deleting.isPending ? "Deleting…" : "Delete for good"}
						</button>
					</>
				) : (
					<>
						<button
							type="button"
							className="settings-secondary"
							disabled={busy}
							onClick={() => restoring.mutate()}
						>
							{restoring.isPending ? "Restoring…" : "Restore"}
						</button>
						<button
							type="button"
							className="settings-secondary"
							disabled={busy}
							onClick={() => setConfirming(true)}
						>
							Delete
						</button>
					</>
				)}
			</div>
			{restoring.error || deleting.error ? (
				<p role="alert" className="settings-row-meta">
					{shownError(restoring.error ?? deleting.error)}
				</p>
			) : null}
		</li>
	);
}
