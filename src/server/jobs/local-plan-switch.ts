import type { ModelMessage } from "ai";
import { SessionItemId } from "#/domain/ids";
import {
	type LocalProvider,
	localRevision,
	localRouteId,
	parseLocalRevision,
	parseLocalRouteId,
} from "#/domain/local-route";
import { failoverNotice, routeLabelText } from "#/domain/model-failover";
import type { OwnModelChange } from "#/domain/own-model";
import {
	nextPlanModel,
	planLabel,
	switchedPlanHistory,
} from "#/domain/plan-switch";
import type { SessionItem } from "#/domain/session-item";
import type { ThreadModel } from "#/domain/y-squared-models";
import type { LocalOwnModelTurn } from "./local-own-model";
import type { TurnBoxTurnSession } from "./turn-box-client";

/** Where a turn stopped because its subscription is used up. */
export type SpentPlan = {
	readonly items: readonly SessionItem[];
	readonly messages: readonly ModelMessage[];
};

export type LocalPlanSwitch = {
	/** What this computer offers now. */
	readonly models: () => readonly ThreadModel[];
	/** The person's "Switch automatically during outages". */
	readonly enabled: () => Promise<boolean>;
	/** The chat (or helper) is on another model from here on. */
	readonly moved?: (from: LocalOwnModelTurn, to: OwnModelChange) => void;
	readonly now?: () => number;
};

/**
 * Runs a turn of a chat this computer keeps alone; when its subscription is
 * used up (`session.planSpent`), the same turn runs on with the next one. The
 * turn is never settled in between: nobody is told it failed or finished.
 */
export async function runWithPlanSwitch<T>(
	session: TurnBoxTurnSession,
	options: LocalPlanSwitch,
	run: (session: TurnBoxTurnSession) => Promise<T>,
): Promise<T> {
	const spent: LocalProvider[] = [];
	let moved = false;
	session.planSpent = async (stopped) => {
		const from = session.turn;
		const provider = parseLocalRevision(from.connection_revision)?.provider;
		if (!provider || !session.isStandalone || session.wasStopped())
			return false;
		spent.push(provider);
		const settings = (from.settings ?? {}) as {
			reasoning?: string;
			speed?: string;
		};
		const routeId = localRouteId(provider, from.model_id);
		const models = options.models();
		const next = nextPlanModel({
			models,
			from: routeId,
			tried: spent,
			...(settings.reasoning ? { reasoning: settings.reasoning } : {}),
		});
		const route = next && parseLocalRouteId(next.model.id);
		if (!next || !route || !(await options.enabled())) return false;
		if (session.wasStopped()) return false;
		const to = route.provider as LocalProvider;
		const fromLabel = {
			model:
				models.find((model) => model.id === routeId)?.label ?? from.model_id,
			connection: planLabel(provider) ?? provider,
		};
		const toLabel = {
			model: next.model.label,
			connection: planLabel(to) ?? to,
		};
		const change: OwnModelChange = {
			modelId: next.model.id,
			harness: next.model.harness,
			label: next.model.label,
			...(next.reasoning ? { reasoning: next.reasoning } : {}),
			at: (options.now ?? Date.now)(),
		};
		const usageBefore = [...stopped.items]
			.reverse()
			.find((item) => item.kind === "userMessage")?.apiUsage;
		await session.checkpoint(
			switchedPlanHistory({
				...stopped,
				from: routeLabelText(fromLabel),
				to: routeLabelText(toLabel),
			}),
			[
				...stopped.items,
				{
					kind: "modelSwitch",
					id: SessionItemId(`${from.id}:switch-${spent.length}`),
					state: "switched",
					message: failoverNotice(fromLabel, toLabel, "usage-limit"),
					reason: "usage-limit",
					from: fromLabel,
					to: { ...toLabel, key: `${to}|${route.modelId}` },
					...(usageBefore ? { usageBefore } : {}),
					modelChange: change,
				},
			],
		);
		const { reasoning: _level, speed: _speed, ...kept } = settings;
		session.turn = {
			...from,
			model_id: route.modelId,
			connection_revision: localRevision(to),
			settings: {
				...kept,
				...(next.reasoning ? { reasoning: next.reasoning } : {}),
			} as typeof from.settings,
		};
		options.moved?.(from, change);
		moved = true;
		return true;
	};
	for (;;) {
		moved = false;
		const outcome = await run(session);
		if (!moved) return outcome;
	}
}
