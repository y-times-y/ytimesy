import { modelConversationName } from "../../domain/model-conversation-routing";
import { deliverTurnSettleNotesDirectly } from "../adapters/turn-settle-notes";
import { deliverUserHubNotesDirectly } from "../adapters/user-hub-notes";
import { noteHubSignals } from "../adapters/user-hub-store";
import { deliverYSquaredCrewDirectly } from "../adapters/y-squared-crew-client";
import { durableObjectLocation } from "./durable-object-location";
import { inEdgeScope } from "./edge-database-scope";
import type { EdgeExecutorEnvironment } from "./environment";
import { crewClientFor } from "./y-squared-crew-service";

/**
 * Edge code tells a user's hub what changed by writing its Postgres rows
 * (user-hub-store.ts), in the invocation's own database scope: no Durable
 * Object, and no request to the edge.
 */
export function registerUserHubNotes(env: EdgeExecutorEnvironment) {
	deliverUserHubNotesDirectly((userId, topics) =>
		inEdgeScope(env, async () => {
			await noteHubSignals(userId, topics);
		}),
	);
	// A turn the lease sweep failed: its chat's object tells the crew and the
	// hub, as it does for a box turn (noteBoxTurn; no items: what the turn
	// last showed stays as the crew has it).
	deliverTurnSettleNotesDirectly((note) =>
		env.MODEL_CONVERSATIONS.getByName(
			modelConversationName(note),
			durableObjectLocation(),
		).noteBoxTurn({
			userId: note.userId,
			sessionId: note.sessionId,
			turnId: note.turnId,
			leaseId: "",
			turnStatus: note.turnStatus,
			items: [],
		}),
	);
	// Y²'s tools read a project's crew from Postgres.
	deliverYSquaredCrewDirectly((projectId) => crewClientFor(env, projectId));
}
