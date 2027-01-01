import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { Effect } from "effect";
import { z } from "zod";
import { machineChangeProblem, machineSizeId } from "#/domain/machine-size";
import { agentSessionMetadataForOwner } from "#/server/adapters/agent-sessions";
import { FreestyleWorkspaceMachinesLive } from "#/server/adapters/freestyle/live";
import {
	projectMachineSize,
	saveProjectMachineSize,
} from "#/server/adapters/project-machine-size";
import { isActiveYSquaredChat } from "#/server/adapters/y-mode";
import { requireUser } from "#/server/auth/auth";
import { requireSameOrigin } from "#/server/http";
import { WorkspaceMachineService } from "#/server/services/capabilities";
import { changeThreadMachine } from "#/server/services/thread-machine-change";

const projectInput = z.object({ projectId: z.uuid() });
export const readMachineSizeFn = createServerFn({ method: "GET" })
	.validator((data: unknown) => projectInput.parse(data))
	.handler(async ({ data }) =>
		projectMachineSize(
			(await requireUser(getRequest().headers)).id,
			data.projectId,
		),
	);

export const saveMachineSizeFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		projectInput.extend({ size: machineSizeId }).parse(data),
	)
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		return saveProjectMachineSize(user.id, data.projectId, data.size);
	});

/** The person picked another size for a thread that is already at work. */
export const resizeThreadMachineFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		projectInput
			.extend({ sessionId: z.uuid(), size: machineSizeId })
			.parse(data),
	)
	.handler(async ({ data }): Promise<{ problem: string | null }> => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		const thread = await agentSessionMetadataForOwner(user.id, data.sessionId);
		if (
			!thread ||
			thread.projectId !== data.projectId ||
			thread.parentSessionId
		)
			throw new Error("This thread is not available.");
		if (await isActiveYSquaredChat(user.id, data.projectId, thread))
			throw new Error("The Super agent has no machine of its own.");
		const machines = await Effect.runPromise(
			WorkspaceMachineService.pipe(
				Effect.provide(FreestyleWorkspaceMachinesLive),
			),
		);
		const change = await changeThreadMachine(
			() => machines,
			{ ...thread, userId: user.id },
			data.size,
		);
		return { problem: machineChangeProblem(change) };
	});
