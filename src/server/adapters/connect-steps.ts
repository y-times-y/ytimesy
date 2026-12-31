import { randomUUID } from "node:crypto";
import type { ConnectSource, ConnectStep } from "#/domain/analytics";
import { captureServerAnalytics } from "./analytics";

/**
 * A step of connecting a plan or a key: started, connected or failed. Only
 * which kind and which step; never the key, the address or the account.
 */
export function noteConnectStep(
	userId: string,
	source: ConnectSource,
	step: ConnectStep,
) {
	void captureServerAnalytics(
		userId,
		"model_connect",
		{ source, step },
		{ key: randomUUID(), timestamp: new Date() },
	);
}
