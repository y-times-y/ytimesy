import type {
	DeviceMoveAnswer,
	DeviceMoveRefusal,
	DeviceMoveRequest,
} from "../../domain/turn-box-protocol";
import type { MachineVerdict } from "./moved-chat-machine";

/**
 * The server's steps of moving a local-only chat (docs/design/local-only-chats.md,
 * 4.6), after the edge checked the device identity and the local-only rollout.
 * Every step is for the signed-in owner only and answers `{ok: true, ...}` or
 * `{ok: false, code, message}`; a refused step changes nothing, and a move that
 * is refused or fails after its history was staged drops that history, so a
 * move leaves the chat whole in the cloud or nothing at all.
 *
 * Ports, so the steps are testable without a database; the live ones are in
 * device-move-cloud-live.ts.
 */
export type MovePage = {
	readonly title: string;
	readonly branch: string | null;
	readonly repository: string | null;
	readonly running: boolean;
	/** The history's revision: the same on every page, or the chat changed between them. */
	readonly rev: string;
	/**
	 * Its latest work is only on the cloud machine (a "not pushed" or "not
	 * committed" notice after the last pull request): a computer builds its
	 * worktree from the remote, so that work would be lost.
	 */
	readonly unpushed?: boolean;
	readonly inCloud: boolean;
	readonly total: number;
	readonly items: readonly { position: number; item: unknown }[];
} | null;

export type DeviceMovePorts = {
	/** The account has answered the cloud question (the first content reaching the cloud). */
	consent(userId: string): Promise<boolean>;
	stage(input: {
		userId: string;
		moveId: string;
		chatId: string;
		from: number;
		items: readonly unknown[];
	}): Promise<number>;
	commit(input: {
		userId: string;
		moveId: string;
		chatId: string;
		projectId: string;
		workspaceId: string;
		branch: string;
		title: string;
		count: number;
	}): Promise<
		| { ok: true }
		| { ok: false; reason: "incomplete" | "chat-exists" | "no-staged-history" }
	>;
	/** Puts the rest of the moving turn in its place in the chat (once). */
	finish(input: {
		userId: string;
		chatId: string;
		after: string | null;
		items: readonly unknown[];
	}): Promise<
		| { ok: true; projectId: string }
		| { ok: false; reason: "not-found" | "running" }
	>;
	abort(userId: string, moveId: string): Promise<boolean>;
	/** Finds or makes the project of a repository the user pushed to. Throws with the person's message when it cannot. */
	projectForRepository(
		userId: string,
		repository: string,
	): Promise<{ projectId: string } | null>;
	workspaceForProject(
		userId: string,
		projectId: string,
	): Promise<{ id: string } | null>;
	/** The project the user's cloud chat belongs to, or null when it is not theirs. */
	chatProject(userId: string, chatId: string): Promise<string | null>;
	saveSecret(input: {
		userId: string;
		projectId: string;
		scope: "project" | "account";
		name: string;
		kind: string;
		value: string;
	}): Promise<void>;
	read(input: {
		userId: string;
		chatId: string;
		from: number;
		limit: number;
	}): Promise<MovePage>;
	/** Whether the chat's cloud machine holds work nobody else has. Deletes nothing. */
	machineWork(userId: string, chatId: string): Promise<MachineVerdict>;
	/**
	 * A chat that comes from its computer again: the machine it had before goes,
	 * after a clean check, so the chat does not find its old files.
	 */
	clearMachine(userId: string, chatId: string): Promise<MachineVerdict>;
	/** The computer holds the chat as it was at `rev`: the cloud's copy leaves every list. */
	returnChat(input: {
		userId: string;
		chatId: string;
		deviceId: string;
		rev: string;
	}): Promise<
		| { ok: true; projectId: string }
		| { ok: false; reason: "not-found" | "changed" | "running" }
	>;
	/** Open pages learn the list changed (fire and forget). */
	notify(userId: string, projectId: string | null): void;
};

/** Items per read page of Move to computer. */
export const MOVE_READ_PAGE = 100;

const refuse = (
	code: DeviceMoveRefusal,
	message: string,
): DeviceMoveAnswer => ({
	ok: false,
	code,
	message,
});

const NO_CONSENT =
	"Choose whether ytimesy may keep this chat in the cloud first (Settings, Privacy). Nothing was sent.";

/** "2 changed files, 1 new file and 1 stash" */
const listed = (found: readonly string[]) =>
	found.length < 2
		? found.join("")
		: `${found.slice(0, -1).join(", ")} and ${found.at(-1)}`;

/** The chat stays in the cloud: what only its machine has, and how to keep it. */
const staysForMachine = (found: readonly string[]) =>
	refuse(
		"machine",
		found.length
			? `Its cloud machine has work that is nowhere else: ${listed(found)}. Ask the chat to commit and push it, then move it.`
			: "ytimesy could not check its cloud machine for work that is nowhere else. Send it a message in the cloud so the machine starts, then move it.",
	);

/** The chat stays on the computer: its old cloud machine is kept. */
const waitsForMachine = (found: readonly string[]) =>
	refuse(
		"machine",
		found.length
			? `This chat's old cloud machine has work that is nowhere else: ${listed(found)}. Nothing was deleted, and the chat stays on this computer. Write to support@ytimesy.com to get that work.`
			: "ytimesy could not check this chat's old cloud machine. Nothing was deleted, and the chat stays on this computer. Try again in a few minutes.",
	);

export async function deviceMove(
	ports: DeviceMovePorts,
	userId: string,
	deviceId: string,
	request: DeviceMoveRequest,
): Promise<DeviceMoveAnswer> {
	switch (request.op) {
		case "stage": {
			if (!(await ports.consent(userId)))
				return refuse("no-consent", NO_CONSENT);
			const staged = await ports.stage({
				userId,
				moveId: request.moveId,
				chatId: request.chatId,
				from: request.from,
				items: request.items,
			});
			return { ok: true, staged };
		}
		case "abort": {
			await ports.abort(userId, request.moveId);
			return { ok: true, aborted: true };
		}
		case "commit": {
			if (!(await ports.consent(userId))) {
				await ports.abort(userId, request.moveId).catch(() => undefined);
				return refuse("no-consent", NO_CONSENT);
			}
			// A refusal or a failure from here on drops the staged history first.
			const dropStage = () =>
				ports.abort(userId, request.moveId).catch(() => undefined);
			let project: { projectId: string } | null;
			try {
				project = await ports.projectForRepository(userId, request.repository);
			} catch (error) {
				await dropStage();
				return refuse(
					"no-project",
					error instanceof Error && error.message
						? error.message
						: "ytimesy could not make a project of that repository.",
				);
			}
			const workspace = project
				? await ports.workspaceForProject(userId, project.projectId)
				: null;
			if (!project || !workspace) {
				await dropStage();
				return refuse(
					"no-project",
					"ytimesy could not open a project for that repository. The branch is pushed; the chat stays on this computer.",
				);
			}
			let committed: Awaited<ReturnType<DeviceMovePorts["commit"]>>;
			try {
				const cleared = await ports.clearMachine(userId, request.chatId);
				if (!cleared.ok) {
					await dropStage();
					return waitsForMachine(cleared.found);
				}
				committed = await ports.commit({
					userId,
					moveId: request.moveId,
					chatId: request.chatId,
					projectId: project.projectId,
					workspaceId: workspace.id,
					branch: request.branch,
					title: request.title?.trim() || "Chat from my computer",
					count: request.count,
				});
			} catch {
				await dropStage();
				return refuse(
					"refused",
					"The server did not take the chat. Nothing was kept there; the chat stays on this computer.",
				);
			}
			if (!committed.ok) {
				await dropStage();
				return committed.reason === "chat-exists"
					? refuse(
							"chat-exists",
							"A chat with this id already holds content in the cloud. Nothing was changed.",
						)
					: refuse(
							"incomplete",
							"The history did not arrive whole. Nothing was kept in the cloud; the chat stays on this computer.",
						);
			}
			ports.notify(userId, project.projectId);
			return { ok: true, projectId: project.projectId };
		}
		case "finish": {
			if (!(await ports.consent(userId)))
				return refuse("no-consent", NO_CONSENT);
			const done = await ports.finish({
				userId,
				chatId: request.chatId,
				after: request.after,
				items: request.items,
			});
			if (!done.ok)
				return done.reason === "running"
					? refuse("running", "That chat is working in the cloud. Try again.")
					: refuse("not-found", "That chat is not in the cloud.");
			ports.notify(userId, done.projectId);
			return { ok: true };
		}
		case "secret": {
			const projectId = await ports.chatProject(userId, request.chatId);
			if (!projectId)
				return refuse("not-found", "That chat is not in the cloud yet.");
			await ports.saveSecret({
				userId,
				projectId,
				scope: request.scope,
				name: request.name,
				kind: request.kind,
				value: request.value,
			});
			// The value never comes back: only that it was saved.
			return { ok: true };
		}
		case "read": {
			const page = await ports.read({
				userId,
				chatId: request.chatId,
				from: request.from,
				limit: MOVE_READ_PAGE,
			});
			if (!page)
				return refuse("not-found", "That chat is not in your account.");
			if (page.running)
				return refuse(
					"running",
					"That chat is working in the cloud. Stop it first, then move it.",
				);
			if (page.unpushed)
				return refuse(
					"not-pushed",
					"This chat's latest work is not pushed to GitHub, so it would be lost. Push it from the cloud chat first. Nothing was changed.",
				);
			// Said before anything is copied; the last step looks again.
			if (request.from === 0) {
				const machine = await ports.machineWork(userId, request.chatId);
				if (!machine.ok) return staysForMachine(machine.found);
			}
			return {
				ok: true,
				rev: page.rev,
				title: page.title,
				branch: page.branch,
				repository: page.repository,
				inCloud: page.inCloud,
				total: page.total,
				items: page.items,
			};
		}
		case "return": {
			const machine = await ports.machineWork(userId, request.chatId);
			if (!machine.ok) return staysForMachine(machine.found);
			const returned = await ports.returnChat({
				userId,
				deviceId,
				chatId: request.chatId,
				rev: request.rev,
			});
			if (!returned.ok)
				return returned.reason === "changed"
					? refuse(
							"changed",
							"The chat changed in the cloud while it was moving. It stays there. Try again.",
						)
					: returned.reason === "running"
						? refuse(
								"running",
								"That chat is working in the cloud. Stop it first, then move it.",
							)
						: refuse("not-found", "That chat is not in your account.");
			ports.notify(userId, returned.projectId);
			return { ok: true };
		}
		case "delete":
			return refuse(
				"refused",
				"Update the ytimesy app to move a chat to this computer. The chat stays in the cloud.",
			);
	}
}
