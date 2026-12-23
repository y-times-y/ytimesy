import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import { isLocalProjectId } from "#/domain/local-chat-reads";
import {
	cacheWrite,
	optimisticMutation,
	saveErrorMessage,
} from "#/lib/optimistic-mutation";
import { useLocalChats } from "../local-devices/use-local-chats";
import {
	readDefaultBranchPushFn,
	saveDefaultBranchPushFn,
} from "./default-branch-push.fn";
import { ProblemLine, SettingsProblem } from "./settings-problem";
import { SettingsSwitch } from "./settings-switch";

export function defaultBranchPushChange(
	queryClient: QueryClient,
	projectId: string,
	save: (input: {
		data: { projectId: string; allowed: boolean };
	}) => Promise<{ allowed: boolean }>,
) {
	const queryKey = ["project-default-branch-push", projectId];
	return {
		mutationFn: (allowed: boolean) => save({ data: { projectId, allowed } }),
		...optimisticMutation<{ allowed: boolean }, boolean>({
			queryClient,
			scope: `project-default-branch-push:${projectId}`,
			writes: (allowed) => [
				cacheWrite<{ allowed: boolean }>(queryKey, (current) => ({
					...current,
					allowed,
				})),
			],
			serverWrites: (data) => [{ queryKey, data }],
		}),
	};
}

export function DefaultBranchPushSettings({
	projectId,
	branch,
	folder,
}: {
	projectId: string;
	/** A project of this computer: its folder, the only one its switch is about. */
	folder?: string;
	/** The project's default branch, for the label. */
	branch: string;
}) {
	const read = useServerFn(readDefaultBranchPushFn);
	const save = useServerFn(saveDefaultBranchPushFn);
	const queryClient = useQueryClient();
	const setting = useQuery({
		queryKey: ["project-default-branch-push", projectId],
		queryFn: () => read({ data: { projectId } }),
		// A project of this computer has no row on the server.
		enabled: !isLocalProjectId(projectId),
	});
	const change = useMutation(
		defaultBranchPushChange(queryClient, projectId, save),
	);
	const onThisComputer = isLocalProjectId(projectId);
	const pickedHere = useLocalChats()?.folders;
	// A computer's project: only the app that holds its folder can change this.
	if (
		onThisComputer &&
		!(
			desktopBridge()?.local?.setDefaultPushGuard &&
			folder &&
			pickedHere?.includes(folder)
		)
	)
		return null;
	const where = branch || "the default branch";
	return (
		<section className="settings-section">
			<header className="settings-section-head">
				<div>
					<h3>Git</h3>
					<p>How agents push.</p>
				</div>
			</header>
			<div className="settings-group">
				{onThisComputer ? null : (
					<div className="settings-row">
						<div className="settings-row-text">
							<label
								htmlFor="project-default-branch-push"
								className="settings-row-title"
							>
								Allow pushes to {branch} without asking
							</label>
							<span
								className="settings-row-meta"
								title={`The agent can push to ${branch} without your approval. Off: it works on its own branch and asks before pushing to ${branch}.`}
							>
								Off: the agent asks first.
							</span>
						</div>
						<div className="settings-row-actions">
							<SettingsSwitch
								id="project-default-branch-push"
								checked={setting.data?.allowed}
								onCheckedChange={(allowed) => change.mutate(allowed)}
							/>
						</div>
					</div>
				)}
				<ComputerPushRows
					where={where}
					onlyFolder={onThisComputer ? folder : undefined}
				/>
			</div>
			{change.error ? (
				<ProblemLine text={saveErrorMessage(change.error)} />
			) : (
				<SettingsProblem
					error={setting.error}
					fallback="Could not load this setting."
					onRetry={() => void setting.refetch()}
				/>
			)}
		</section>
	);
}

/**
 * This computer's own choice, per folder picked here (the app keeps it): on,
 * the agent's chats in that folder push to the default branch without asking;
 * off (the default), the push waits for the approval card.
 */
function ComputerPushRows({
	where,
	onlyFolder,
}: {
	where: string;
	/** In a folder's own project: that folder alone, so the switch is never another project's. */
	onlyFolder?: string;
}) {
	const local = desktopBridge()?.local;
	const state = useLocalChats();
	const [failed, setFailed] = useState<string | null>(null);
	if (!local?.setDefaultPushGuard || !state?.folders.length) return null;
	const set = local.setDefaultPushGuard;
	const folders = onlyFolder
		? state.folders.filter((folder) => folder === onlyFolder)
		: state.folders;
	return (
		<>
			{folders.map((folder, index) => {
				const allowed = state.defaultPushGuardOff?.includes(folder) ?? false;
				const name = folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;
				// Two folders can have one name: the label is its own switch's.
				const id = `computer-default-branch-push-${index}`;
				return (
					<div className="settings-row" key={folder}>
						<div className="settings-row-text">
							<label htmlFor={id} className="settings-row-title">
								Allow pushes to {where} without asking
								{onlyFolder ? null : `: ${name}`}
							</label>
							<span
								className="settings-row-meta"
								title={`${folder}. Chats on this computer push to ${where} without your approval. Off: the agent asks first.`}
							>
								Off: the agent asks first.
							</span>
						</div>
						<div className="settings-row-actions">
							<SettingsSwitch
								id={id}
								checked={allowed}
								onCheckedChange={(next) => {
									setFailed(null);
									void set(folder, !next).catch(() =>
										setFailed("Could not save this setting."),
									);
								}}
							/>
						</div>
					</div>
				);
			})}
			{failed ? <p role="alert">{failed}</p> : null}
		</>
	);
}
