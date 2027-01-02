import { AppState } from "react-native";
import { type LiveBox, liveBoxIsOver } from "#/domain/phone-agents";
import { PHONE_AGENTS_PATH } from "#/domain/phone-notifications";
import { getJson } from "@/lib/api";
import { isRunning } from "@/lib/chats";
import { agentsBoxes } from "@/widgets/agents-box";
import { useApp } from "./app";

/**
 * The box on an iPhone's Lock Screen (widgets/agents-box). Only an app that is
 * open may start one, so it does when work starts; from then on the server
 * keeps it up to date (server/adapters/phone-notifications.ts).
 */
export const HAS_LIVE_BOX = agentsBoxes !== null;
/** A turn just sent takes a moment to be one. */
const SETTLE_MS = 800;
const AGAIN_MS = 3_000;

let token: string | null = null;
/** Where the server reaches the box; null while there is none. */
export const liveBoxToken = () => token;

/** Resolves when nothing of it is on the phone. */
export async function endLiveBox() {
	token = null;
	for (const shown of agentsBoxes?.getInstances() ?? [])
		await shown.end("immediate");
}

/** Keeps the box to what the server says, until stopped. Null without boxes. */
export function keepLiveBox(
	wanted: () => boolean,
	tokenChanged: () => void,
): { show(): void; stop(): void } | null {
	const boxes = agentsBoxes;
	if (!boxes) return null;
	let listening: { remove(): void } | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;
	const tell = (next: string | null) => {
		if (next === token) return;
		token = next;
		tokenChanged();
	};
	const sync = async () => {
		if (stopped || AppState.currentState !== "active") return;
		if (!wanted()) {
			await endLiveBox();
			return tell(null);
		}
		const { box } = await getJson<{ box: LiveBox | null }>(PHONE_AGENTS_PATH);
		if (stopped || AppState.currentState !== "active") return;
		const [shown, ...spare] = boxes.getInstances();
		for (const extra of spare) await extra.end("immediate");
		if (!box || liveBoxIsOver(box)) {
			// The person is looking at the app: the box has nothing to add.
			await shown?.end("immediate");
			return tell(null);
		}
		if (shown) await shown.update(box);
		const kept = shown ?? boxes.start(box);
		listening?.remove();
		listening = kept.addPushTokenListener(({ pushToken }) => tell(pushToken));
		const now = await kept.getPushToken();
		if (now) tell(now);
	};
	const soon = (after: number) => {
		clearTimeout(timer);
		timer = setTimeout(() => {
			// Offline, or the system refused: once more, then at the next change.
			sync().catch((cause) => {
				// The phone's own log is the only place that can say why.
				console.error("The box did not change:", cause);
				if (after !== AGAIN_MS) soon(AGAIN_MS);
			});
		}, after);
	};
	const running = () =>
		useApp
			.getState()
			.chats.filter((chat) => !chat.deviceId && isRunning(chat))
			.map(({ id, waitingOn }) => `${id}:${waitingOn ?? ""}`)
			.join();
	let last = running();
	const stops = [
		useApp.subscribe(() => {
			const now = running();
			if (now === last) return;
			last = now;
			soon(SETTLE_MS);
		}),
		(() => {
			const change = AppState.addEventListener("change", (state) => {
				if (state === "active") soon(0);
			});
			return () => change.remove();
		})(),
	];
	soon(0);
	return {
		show: () => soon(0),
		stop: () => {
			stopped = true;
			clearTimeout(timer);
			listening?.remove();
			for (const stop of stops) stop();
		},
	};
}
