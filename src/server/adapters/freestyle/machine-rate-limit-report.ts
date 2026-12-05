import { alertHour, type OwnerAlert } from "#/domain/owner-alerts";
import { recordInterruption } from "../interruption-events";
import { alertOwner } from "../owner-alerts";
import type { MachineRateLimitHit } from "./machine-failure";

const CAPACITY_ALERT_TEXT = [
	'Freestyle answered 429 to a machine start: "server is at capacity; try again shortly" or "infrastructure overloaded: VM start capacity queue wait expired".',
	"This is the provider's own capacity, not one of our account limits (running VMs, machines, disk).",
	'Users see "Starting machine…" while we retry with jittered backoff (each start already waits in Freestyle\'s queue for about two minutes; we retry several times, honouring Retry-After).',
	"Nothing to free on our side. If it persists for hours, contact Freestyle support with the request ids from the logs.",
	"Further hits this hour are not emailed; each is an interruption_event row (kind machine.provider_capacity).",
].join(" ");

function accountLimitAlertText(limit: MachineRateLimitHit["limit"]) {
	const named =
		limit && limit !== "unspecified"
			? ` (limit: ${limit})`
			: " (the response did not name the limit)";
	return `Freestyle answered 429 to a machine start${named}. Users see "Starting machine…" while it retries. If the limit is storage or running machines, free machines (pause or delete idle ones); the storage alerts are owned by the retention work. Further hits this hour are not emailed; each is an interruption_event row (kind machine.rate_limited).`;
}

function alertFor(hit: MachineRateLimitHit, now?: Date): OwnerAlert {
	if (hit.limit === "provider-capacity")
		return {
			kind: "provider-capacity",
			key: alertHour(now),
			subject: "ytimesy: Freestyle is at capacity (machine start delayed)",
			text: CAPACITY_ALERT_TEXT,
		};
	return {
		kind: "provider-account-limit",
		key: alertHour(now),
		subject: "ytimesy: the machine provider's account limit was hit",
		text: accountLimitAlertText(hit.limit),
	};
}

/**
 * One provider limit hit (a Freestyle 429 on a machine call: an account
 * limit, or the provider's own capacity): an interruption_event row, and an
 * owner email at most once an hour. Never throws; never awaited.
 */
export function reportMachineRateLimit(
	hit: MachineRateLimitHit,
	deps: {
		record?: typeof recordInterruption;
		alert?: typeof alertOwner;
		now?: Date;
	} = {},
): Promise<void> {
	return (async () => {
		try {
			await (deps.record ?? recordInterruption)({
				kind:
					hit.limit === "provider-capacity"
						? "machine.provider_capacity"
						: "machine.rate_limited",
				sessionId: hit.slug,
				cause: `${hit.operation} attempt ${hit.attempt}${hit.limit ? ` (${hit.limit}${hit.reason ? `: ${hit.reason}` : ""})` : ""}`,
				recovered: true,
				userVisible: false,
			});
			await (deps.alert ?? alertOwner)(alertFor(hit, deps.now));
		} catch {
			console.warn("Machine rate limit report failed.");
		}
	})();
}
