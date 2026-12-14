import { parseLocalRouteId } from "./local-route";
import type { ThreadModelChoices } from "./y-squared-models";

/** How long a route that ran here counts as known to run. */
export const RAN_RECENTLY_MS = 30 * 60_000;

/**
 * Routes that ran a turn on this computer within RAN_RECENTLY_MS but that the
 * model list (what the Super agent's tools and the composer read) says cannot
 * run, with no reason that explains it (a usage limit, a login signed out or
 * expired since). Two parts of the app answering "can this computer run R"
 * differently: the class of the owner's bug of 2026-12-14. Empty when they agree.
 */
export function staleRouteClaims(input: {
	/** Route id (`local/<provider>/<model>`) to when a turn on it last finished well. */
	readonly ran: ReadonlyMap<string, number>;
	readonly choices: ThreadModelChoices;
	readonly now?: number;
}): string[] {
	const now = input.now ?? Date.now();
	const explained = new Set(input.choices.explained ?? []);
	return [...input.ran]
		.filter(([, at]) => now - at <= RAN_RECENTLY_MS)
		.map(([route]) => route)
		.filter((route) => {
			const provider = parseLocalRouteId(route)?.provider;
			if (!provider || explained.has(provider)) return false;
			const listed = input.choices.models.find((model) => model.id === route);
			// Listed but not usable for a stated reason (a plan's limit) is an answer.
			if (listed) return !listed.usable && !listed.unavailable;
			// Its provider is offered (the model left the plan's catalog): not this check.
			if (
				input.choices.models.some(
					(model) => parseLocalRouteId(model.id)?.provider === provider,
				)
			)
				return false;
			return true;
		});
}
