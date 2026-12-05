import fs from "node:fs";
import path from "node:path";

/**
 * What an ACP agent may do on this computer, decided by ytimesy and never by
 * the agent (docs/local-execution.md, "ACP agents"). The rule is the local
 * routes' own: inside the chat's worktree an action is allowed; anything
 * outside it is refused. Pushes to the default branch stay with the git
 * guard, which the agent's commands and ours both run under.
 */

/** The real path of a file or of its nearest existing parent (a file not yet written has none). */
function realOrParent(file: string): string {
	let current = path.resolve(file);
	const tail: string[] = [];
	for (;;) {
		try {
			return path.join(fs.realpathSync(current), ...tail.reverse());
		} catch {
			const parent = path.dirname(current);
			if (parent === current) return path.resolve(file);
			tail.push(path.basename(current));
			current = parent;
		}
	}
}

/**
 * Whether a path is inside the worktree. Symlinks are followed (a link in
 * the worktree to somewhere else is outside), and a relative path is the
 * worktree's own.
 */
export function insideWorktree(worktree: string, file: string): boolean {
	if (typeof file !== "string" || !file || file.includes("\0")) return false;
	const root = realOrParent(worktree);
	const target = realOrParent(path.resolve(worktree, file));
	const relative = path.relative(root, target);
	return (
		relative === "" ||
		(!relative.startsWith("..") && !path.isAbsolute(relative))
	);
}

type Row = Record<string, unknown>;

function row(value: unknown): Row | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Row)
		: null;
}

/** Every file path a tool call names: its locations, its diffs and the usual input keys. */
export function toolCallPaths(toolCall: unknown): string[] {
	const call = row(toolCall) ?? {};
	const paths: string[] = [];
	for (const location of Array.isArray(call.locations) ? call.locations : []) {
		const file = row(location)?.path;
		if (typeof file === "string") paths.push(file);
	}
	for (const part of Array.isArray(call.content) ? call.content : []) {
		const item = row(part);
		if (item?.type === "diff" && typeof item.path === "string")
			paths.push(item.path);
	}
	const raw = row(call.rawInput);
	for (const key of [
		"file_path",
		"path",
		"filePath",
		"destination",
		"source",
		"cwd",
	])
		if (typeof raw?.[key] === "string") paths.push(raw[key] as string);
	return paths;
}

export type PermissionOption = {
	readonly optionId: string;
	readonly name?: string;
	readonly kind: string;
};

export type PermissionDecision = {
	readonly allow: boolean;
	/** Why it was refused, for the chat; absent when allowed. */
	readonly reason?: string;
	/** The ACP outcome to send back. */
	readonly outcome:
		| { readonly outcome: "selected"; readonly optionId: string }
		| { readonly outcome: "cancelled" };
};

/**
 * The answer to `session/request_permission`. Allowed: the one-time allow
 * option (never "always": ytimesy keeps no standing grant on the agent's
 * behalf). Refused: the one-time reject option, else a cancelled outcome.
 */
export function decidePermission(
	worktree: string,
	request: { toolCall?: unknown; options?: unknown },
): PermissionDecision {
	const options = (
		Array.isArray(request.options) ? request.options : []
	).flatMap((option): PermissionOption[] => {
		const item = row(option);
		return item &&
			typeof item.optionId === "string" &&
			typeof item.kind === "string"
			? [{ optionId: item.optionId, kind: item.kind }]
			: [];
	});
	const outside = toolCallPaths(request.toolCall).find(
		(file) => !insideWorktree(worktree, file),
	);
	const refuse = (reason: string): PermissionDecision => {
		const reject =
			options.find((option) => option.kind === "reject_once") ??
			options.find((option) => option.kind === "reject_always");
		return {
			allow: false,
			reason,
			outcome: reject
				? { outcome: "selected", optionId: reject.optionId }
				: { outcome: "cancelled" },
		};
	};
	if (outside)
		return refuse(
			`Refused: ${outside} is outside this chat's project folder copy.`,
		);
	const allow = options.find((option) => option.kind === "allow_once");
	if (!allow) return refuse("The agent offered no one-time allow option.");
	return {
		allow: true,
		outcome: { outcome: "selected", optionId: allow.optionId },
	};
}
