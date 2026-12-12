import { randomUUID } from "node:crypto";
import { detectMediaType } from "@ai-sdk/provider-utils";
import type { WorkspaceId } from "#/domain/ids";
import {
	AGENT_ATTACHMENT_DIRECTORY,
	attachmentPath,
	base64ByteLength,
	declaredMediaType,
	type IncomingAttachment,
	type MessageAttachment,
	safeAttachmentName,
} from "#/domain/message-attachment";
import { isPastedText, pastedTextFields } from "#/domain/pasted-text";
import { posixShellQuoted as quote } from "#/domain/posix-command";
import type { SessionItem } from "#/domain/session-item";
import {
	downloadMessageAttachment,
	uploadMessageAttachment,
} from "../adapters/checkpoints/storage";
import type { WorkspaceMachines } from "./workspace-machines";

/** Store each file privately before the message is queued; the item keeps metadata only. */
export async function storeMessageAttachments(
	userId: string,
	sessionId: string,
	files: readonly IncomingAttachment[] | undefined,
): Promise<MessageAttachment[]> {
	if (!files?.length) return [];
	const names = new Set<string>();
	return Promise.all(
		files.map(async (file) => {
			const id = randomUUID();
			let name = safeAttachmentName(file.name);
			// Two files with one name stay distinct; each also has its own directory.
			for (let copy = 2; names.has(name); copy++)
				name = `${copy}-${safeAttachmentName(file.name)}`;
			names.add(name);
			const detected = detectMediaType({
				data: file.base64,
				topLevelType: "image",
			});
			await uploadMessageAttachment(userId, sessionId, id, file.base64);
			const mediaType = detected ?? declaredMediaType(file.mediaType);
			return {
				id,
				name,
				mediaType,
				size: base64ByteLength(file.base64),
				...(isPastedText({ name, mediaType })
					? pastedTextFields(
							Buffer.from(file.base64, "base64").toString("utf8"),
						)
					: {}),
			};
		}),
	);
}

/** The full text of a pasted text attachment, for its preview. */
export async function pastedTextContent(
	userId: string,
	sessionId: string,
	attachment: MessageAttachment,
) {
	if (!isPastedText(attachment)) throw new Error("Not pasted text.");
	const base64 = await downloadMessageAttachment(
		userId,
		sessionId,
		attachment.id,
	);
	return Buffer.from(base64, "base64").toString("utf8");
}

export function sessionAttachments(items: readonly SessionItem[]) {
	return items.flatMap((item) =>
		item.kind === "userMessage" ? (item.attachments ?? []) : [],
	);
}

/**
 * Write any attachment the machine lacks; a rebuilt VM gets every file back.
 * The directory is 711: nobody else lists it, but a read-only helper (its own
 * Linux user) opens a file by the path the lead passes on (the id is random).
 */
export async function materializeMessageAttachments(
	machines: WorkspaceMachines,
	vm: WorkspaceId,
	userId: string,
	sessionId: string,
	attachments: readonly MessageAttachment[],
) {
	if (!attachments.length) return;
	const listed = await machines.exec(
		vm,
		`mkdir -p ${quote(AGENT_ATTACHMENT_DIRECTORY)} && chmod 711 ${quote(AGENT_ATTACHMENT_DIRECTORY)} && for f in ${attachments.map((attachment) => quote(attachmentPath(attachment))).join(" ")}; do [ -f "$f" ] && printf '%s\\n' "$f"; done; true`,
		15_000,
	);
	if (listed.exitCode)
		throw new Error("Could not prepare attached files in the workspace.");
	const present = new Set(listed.stdout.split("\n").filter(Boolean));
	// Every missing file is tried, so one bad file does not hide the others; the
	// error names each failed file and why (the caller only logs it).
	const failures: string[] = [];
	for (const attachment of attachments) {
		const path = attachmentPath(attachment);
		if (present.has(path)) continue;
		try {
			const base64 = await downloadMessageAttachment(
				userId,
				sessionId,
				attachment.id,
			);
			const staged = `${AGENT_ATTACHMENT_DIRECTORY}/${attachment.id}.b64`;
			await machines.writeTextFile(vm, staged, base64);
			const written = await machines.exec(
				vm,
				// Modes set outright: a shell with umask 077 would leave them private.
				`mkdir -p ${quote(`${AGENT_ATTACHMENT_DIRECTORY}/${attachment.id}`)} && chmod 711 ${quote(`${AGENT_ATTACHMENT_DIRECTORY}/${attachment.id}`)} && base64 -d < ${quote(staged)} > ${quote(path)} && chmod 644 ${quote(path)} && rm -f ${quote(staged)}`,
				30_000,
			);
			if (written.exitCode)
				throw new Error(
					`write exited ${written.exitCode}: ${written.stderr.trim().slice(0, 200)}`,
				);
		} catch (error) {
			failures.push(
				`${attachment.name} (${attachment.id}): ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	if (failures.length)
		throw new Error(`Could not restore attached files: ${failures.join("; ")}`);
}
