import { HUB_ONLINE_WINDOW_MS } from "#/domain/device-hub-protocol";
import { localFirstEnabledFor } from "#/domain/turn-executor";
import { callerDeviceId } from "./caller-device";
import { database } from "./database";
import {
	chatPlacement,
	DEVICE_ONLINE_MS,
	deviceForLiveRead,
} from "./local-devices";

/**
 * Owner decision (docs/design/local-first-chats.md): a computer that is off
 * shows NOTHING of its chats on the web or a phone. Behind
 * YTIMESY_LOCAL_FIRST, the sidebar queries omit a computer's chats while it is
 * offline, and opening one fails closed with a plain message. The desktop app
 * (a request that proves a device identity) is not filtered, and neither is
 * the cloud's own work (no request: Y², jobs).
 */
export const COMPUTER_OFF_MESSAGE =
	"Your computer is off. Turn it on to read this chat.";

export class ComputerOffError extends Error {
	constructor() {
		super(COMPUTER_OFF_MESSAGE);
		this.name = "ComputerOffError";
	}
}

/** True when this request is a browser or phone (not a desktop app, not the cloud's own work) of a user on the rollout. */
export async function hidesOfflineComputers(userId: string) {
	return (
		localFirstEnabledFor(userId) && (await callerDeviceId(userId)) === null
	);
}

/**
 * SQL for `agent_session s`: the chat is not on a computer, or its computer is
 * online (heartbeat within 60 s, or the hub's mark within its window).
 */
export const CHAT_VISIBLE_WHILE_COMPUTER_ONLINE_SQL = `(s.execution_place <> 'device' or exists (
 select 1 from local_device d where d.id=s.device_id and d.user_id=s.user_id and d.revoked_at is null
  and (d.last_seen_at > now() - make_interval(secs => ${DEVICE_ONLINE_MS / 1000})
   or (d.hub_connected and d.last_seen_at > now() - make_interval(secs => ${HUB_ONLINE_WINDOW_MS / 1000})))))`;

/**
 * SQL for `agent_session s`: the chat is not the Super agent of a computer the
 * person REMOVED. Removing a computer only marks it removed (its chats stay
 * for the record), so without this its Super agent row kept showing in the
 * sidebar, for the desktop app too, long after the computer was gone.
 */
export const NOT_REMOVED_COMPUTER_Y_SQUARED_SQL = `(s.chat_role is distinct from 'y2' or s.execution_place is distinct from 'device' or not exists (
 select 1 from local_device d where d.id = s.device_id and d.revoked_at is not null))`;

/** Throws ComputerOffError when this request may not read the chat now because its computer is off. */
export async function assertChatReadableNow(userId: string, sessionId: string) {
	if (!(await hidesOfflineComputers(userId))) return;
	const placed = await chatPlacement(userId, sessionId);
	if (!placed || placed.place !== "device") return;
	const device = placed.deviceId
		? await deviceForLiveRead(userId, placed.deviceId)
		: null;
	if (!device?.online) throw new ComputerOffError();
}

/**
 * True when a browser or phone (not the desktop app) reads a chat whose
 * content lives on its computer: the page then reads it live from there
 * (src/features/sessions/web-live-source.ts). One indexed read, made only for
 * those readers under the flag.
 */
export async function chatLivesOnComputerForBrowser(
	userId: string,
	sessionId: string,
) {
	if (!(await hidesOfflineComputers(userId))) return false;
	const result = await database().query(
		"select 1 from agent_session where id=$1 and user_id=$2 and content_home='device'",
		[sessionId, userId],
	);
	return (result.rowCount ?? 0) > 0;
}
