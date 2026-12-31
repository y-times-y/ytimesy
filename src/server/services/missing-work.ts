import { randomUUID } from "node:crypto";
import { z } from "zod";
import { WorkspaceId } from "#/domain/ids";
import type { RestoredCheckpoint } from "../adapters/checkpoints/guest";
import type { WorkspaceMachines } from "./workspace-machines";

/**
 * What a chat's new machine lacks after its old one was gone: everything not
 * pushed (no copy existed), or the files its last copy names as left out.
 */
const missingWork = z.discriminatedUnion("saved", [
	z.object({ saved: z.literal("nothing") }),
	z.object({
		saved: z.literal("all-but-named-files"),
		files: z.array(z.object({ name: z.string(), bytes: z.number() })).min(1),
		more: z.number(),
	}),
]);
export type MissingWork = z.infer<typeof missingWork>;

export const NOTHING_SAVED: MissingWork = { saved: "nothing" };

export function missingAfterRestore(
	restored: RestoredCheckpoint,
): MissingWork | undefined {
	if (!restored.leftOut?.files.length) return undefined;
	return {
		saved: "all-but-named-files",
		files: restored.leftOut.files.map(({ name, bytes }) => ({ name, bytes })),
		more: restored.leftOut.more,
	};
}

/**
 * Left on the new machine by whoever made it (the server or the edge), read by
 * the chat's turns (on the server or in a turn box). It stays there: a turn
 * that ended before it could tell leaves the telling to the next one.
 */
const MISSING_WORK_PATH = "/tmp/ytimesy-missing-work.json";
const missingWorkRecord = z.object({
	/** One per lost machine: the notice in the chat carries it, so it is told once. */
	id: z.string(),
	missing: missingWork,
});
export type MissingWorkRecord = z.infer<typeof missingWorkRecord>;

export async function recordMissingWork(
	machines: Pick<WorkspaceMachines, "writeTextFile">,
	vm: string,
	missing: MissingWork,
) {
	const record: MissingWorkRecord = {
		id: `missing-work:${randomUUID()}`,
		missing,
	};
	await machines.writeTextFile(
		WorkspaceId(vm),
		MISSING_WORK_PATH,
		JSON.stringify(record),
	);
}

/** What the chat's machine lacks and its transcript does not say yet. */
export async function untoldMissingWork(
	workspace: {
		readonly machines: Pick<WorkspaceMachines, "readTextFile">;
		readonly vm: WorkspaceId;
	},
	told: (id: string) => boolean,
): Promise<MissingWorkRecord | null> {
	try {
		const text = await workspace.machines.readTextFile(
			workspace.vm,
			MISSING_WORK_PATH,
		);
		if (!text) return null;
		const record = missingWorkRecord.parse(JSON.parse(text));
		return told(record.id) ? null : record;
	} catch {
		console.warn("Could not read what the chat's machine is missing.");
		return null;
	}
}

const NAMED_TO_THE_PERSON = 10;

function size(bytes: number) {
	if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
	if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
	return `${Math.ceil(bytes / 1e3)} kB`;
}

function namedFiles(
	missing: Extract<MissingWork, { saved: "all-but-named-files" }>,
	limit = missing.files.length,
) {
	const named = missing.files
		.slice(0, limit)
		.map(
			({ name, bytes }) =>
				`${name.replace(/\p{C}/gu, "?").slice(0, 200)} (${size(bytes)})`,
		);
	const more = missing.files.length - named.length + missing.more;
	return `${named.join(", ")}${more ? ` and ${more} more` : ""}`;
}

export function missingWorkNotice(missing: MissingWork) {
	return missing.saved === "nothing"
		? "This chat's cloud machine no longer exists and had no saved copy, so a new one was made from GitHub. Any changes that were not pushed are missing."
		: `This chat's cloud machine no longer exists, so a new one was made from its last saved copy. The copy could not hold these files, and they are missing: ${namedFiles(missing, NAMED_TO_THE_PERSON)}.`;
}

export function missingWorkNote(missing: MissingWork) {
	return [
		"Workspace notice: this chat's previous machine no longer exists and a new one took its place.",
		missing.saved === "nothing"
			? "There was no saved copy of it: the files come from GitHub, and any change that was not pushed is missing."
			: `Your work was put back from its last saved copy, except these files the copy could not hold: ${namedFiles(missing)}.`,
		"Processes you had running (dev servers, watchers) are not running.",
		"Before you continue, run `git status` and `git log`, compare them with what you did earlier in this conversation, tell the user what is missing, and redo what you can.",
	].join(" ");
}
