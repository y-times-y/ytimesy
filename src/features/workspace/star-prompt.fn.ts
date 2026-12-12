import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import {
	dismissStarPrompt,
	openedStarPage,
	readStarPrompt,
	starRepository,
} from "#/server/adapters/star-prompt";
import { requireUser } from "#/server/auth/auth";
import { requireSameOrigin } from "#/server/http";

/** An empty object, so the call has the JSON body requireSameOrigin needs. */
const noInput = (data: unknown) => z.object({}).strict().parse(data);

/** Whether the "Star on GitHub" card may show to this account (it has not decided yet). */
export const readStarPromptFn = createServerFn({ method: "GET" }).handler(
	async () => readStarPrompt((await requireUser(getRequest().headers)).id),
);

/** "Star on GitHub": "open-page" when the page should open the repository instead. */
export const starRepositoryFn = createServerFn({ method: "POST" })
	.validator(noInput)
	.handler(async () => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		return { result: await starRepository(user.id) };
	});

/** Close or "Not now": never shown again for this account. */
export const dismissStarPromptFn = createServerFn({ method: "POST" })
	.validator(noInput)
	.handler(async () => {
		requireSameOrigin(getRequest());
		await dismissStarPrompt((await requireUser(getRequest().headers)).id);
		return { due: false };
	});

/** "Star on GitHub" opened the repository page (no login, or no permission to star). */
export const openedStarPageFn = createServerFn({ method: "POST" })
	.validator(noInput)
	.handler(async () => {
		requireSameOrigin(getRequest());
		await openedStarPage((await requireUser(getRequest().headers)).id);
		return { due: false };
	});
