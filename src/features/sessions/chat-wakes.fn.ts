import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { activeWakes, cancelWake } from "#/server/adapters/chat-wakes";
import { requireUser } from "#/server/auth/auth";
import { requireSameOrigin } from "#/server/http";

/** What one of the user's chats waits to be woken for (its commands are read with the background ones). */
export const readChatWakesFn = createServerFn({ method: "GET" })
	.validator((data: unknown) => z.object({ sessionId: z.uuid() }).parse(data))
	.handler(async ({ data }) => {
		const user = await requireUser(getRequest().headers);
		return activeWakes(user.id, data.sessionId);
	});

export const cancelChatWakeFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z.object({ sessionId: z.uuid(), id: z.uuid() }).parse(data),
	)
	.handler(async ({ data }) => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		await cancelWake({ ...data, userId: user.id, now: Date.now() });
	});
