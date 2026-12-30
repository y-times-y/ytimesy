import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useRef } from "react";
import { Button } from "#/components/ui/button";
import type { ListedModel } from "#/domain/listed-model";
import { modelRouteId, parseModelRouteId } from "#/domain/model-connection";
import {
	type PlanModel,
	planModelToContinueOn,
	rejectedKeyItemId,
} from "#/domain/rejected-key";
import type { SessionItem } from "#/domain/session-item";
import { getClaudeSubscription } from "./claude-subscription.fn";
import {
	preferredSessionModelId,
	sessionModelsFromListed,
} from "./model-capabilities";
import { getModelConnections } from "./model-connections.fn";

/** A failure's own way on, drawn in its row in place of the stored sentence. */
export type FailureWayOn = {
	readonly itemId: string;
	readonly message: string;
	readonly actions: React.ReactNode;
};

/**
 * The open chat stopped because the person's own key was refused: which key,
 * and the signed-in plan's model it can go on with. Reads nothing until then.
 */
export function useRejectedKey(input: {
	readonly items: readonly SessionItem[];
	/** The model the chat ran on, as its view names it. */
	readonly chatModelId: string | null | undefined;
	readonly codexModels: readonly ListedModel[] | undefined;
	readonly lastUsed: readonly (string | undefined)[];
	/** A chat with no machine: Claude needs the person's runner. */
	readonly noMachine: boolean;
}) {
	const itemId = rejectedKeyItemId(input.items);
	const connectionId = input.chatModelId
		? (parseModelRouteId(input.chatModelId)?.connectionId ?? null)
		: null;
	const enabled = itemId !== null && connectionId !== null;
	const loadConnections = useServerFn(getModelConnections);
	const loadClaude = useServerFn(getClaudeSubscription);
	const connections = useQuery({
		queryKey: ["model-connections"],
		queryFn: () => loadConnections(),
		enabled,
	});
	const claude = useQuery({
		queryKey: ["claude-subscription"],
		queryFn: () => loadClaude(),
		staleTime: 30_000,
		enabled,
	});
	// The key's revision when its failure was first seen: another one means it was replaced.
	const seen = useRef<{ itemId: string; revision: string } | null>(null);
	const connection = connections.data?.find((row) => row.id === connectionId);
	if (!enabled || !connection || connection.subscription) return null;
	if (seen.current?.itemId !== itemId)
		seen.current = { itemId, revision: connection.revision };
	const claudeModels: PlanModel[] =
		claude.data?.enabled &&
		claude.data.status === "connected" &&
		(!input.noMachine || claude.data.ySquaredRunner)
			? claude.data.models.map((model) => ({
					harnessId: "api",
					modelId: model.id,
					label: model.label,
				}))
			: [];
	const plans = [
		claudeModels,
		preferredFirst(input.codexModels ?? []).map(
			(model): PlanModel => ({
				harnessId: "codex",
				modelId: model.id,
				label: model.label,
			}),
		),
		...(connections.data ?? [])
			.filter((row) => row.subscription?.status === "ready")
			.map((row) =>
				row.models.map(
					(model): PlanModel => ({
						harnessId: "api",
						modelId: modelRouteId(row.id, model.id),
						label: model.label,
					}),
				),
			),
	];
	return {
		itemId,
		connectionId: connection.id,
		label: connection.label,
		replaced: seen.current.revision !== connection.revision,
		next: claude.isPending
			? null
			: planModelToContinueOn(plans, input.lastUsed),
	};
}

function preferredFirst(models: readonly ListedModel[]) {
	const first = preferredSessionModelId(sessionModelsFromListed(models));
	return [...models].sort(
		(a, b) => Number(b.id === first) - Number(a.id === first),
	);
}

export function rejectedKeyWayOn(
	rejected: NonNullable<ReturnType<typeof useRejectedKey>>,
	actions: {
		readonly disabled: boolean;
		readonly onReplace?: () => void;
		readonly onRetry: () => void;
		readonly onContinue: (model: PlanModel) => void;
	},
): FailureWayOn {
	const { next } = rejected;
	return {
		itemId: rejected.itemId,
		message: rejected.replaced
			? `The key for ${rejected.label} was replaced.`
			: `${rejected.label} rejected your API key.`,
		actions: (
			<span className="session-way-on">
				{rejected.replaced ? (
					<Button
						type="button"
						size="sm"
						disabled={actions.disabled}
						onClick={actions.onRetry}
					>
						Try again
					</Button>
				) : actions.onReplace ? (
					<Button type="button" size="sm" onClick={actions.onReplace}>
						Replace key
					</Button>
				) : null}
				{next && !rejected.replaced ? (
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="text-foreground"
						disabled={actions.disabled}
						onClick={() => actions.onContinue(next)}
					>
						Continue on {next.label}
					</Button>
				) : null}
			</span>
		),
	};
}
