import { Effect } from "effect";
import { withEc2Workspaces } from "../adapters/ec2-workspace/live";
import { readFreestyleApiKey } from "../adapters/freestyle/api-key";
import { createFreestyleWorkspaceMachines } from "../adapters/freestyle/workspace-machines";

/**
 * The machines an answer between agents is sent with: the person's own send
 * path into the asker's chat (a thread that wakes may start its machine), as
 * the crew's wakes do (y-squared-crew-service.ts).
 */
export function replyMachines() {
	return withEc2Workspaces(
		createFreestyleWorkspaceMachines(Effect.runSync(readFreestyleApiKey())),
	);
}
