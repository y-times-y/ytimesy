import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { isDesktopUserAgent } from "#/domain/desktop-bridge";
import { folderProjectRefusal } from "#/domain/folder-project";
import {
	localDevicesEnabledFor,
	localOnlyEnabledFor,
} from "#/domain/turn-executor";
import { saveFolderProject } from "#/server/adapters/projects";
import { requireUser } from "#/server/auth/auth";
import { requireSameOrigin } from "#/server/http";

const folderProjectInput = z.object({
	// A folder's last part: never a path (the path stays on the computer).
	name: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.refine((name) => !/[\\/]/.test(name), "A name, not a path."),
});

/**
 * The desktop app's "Open a folder": a project that is a folder on this
 * computer (no GitHub repository). Desktop app and local chats only: with
 * local chats off for the account, or from a browser, it is refused and
 * nothing is written. Migration 20261205000000.
 */
export const addFolderProjectFn = createServerFn({ method: "POST" })
	.validator((data: unknown) => folderProjectInput.parse(data))
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		const refusal = folderProjectRefusal({
			desktopApp: isDesktopUserAgent(getRequest().headers.get("user-agent")),
			localDevices: localDevicesEnabledFor(user.id),
			localOnly: localOnlyEnabledFor(user.id),
		});
		if (refusal) throw new Error(refusal);
		return saveFolderProject(user.id, data.name);
	});
