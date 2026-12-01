import { randomUUID } from "node:crypto";
import {
	type DeviceCapabilities,
	localPlaceAllowed,
	parseDeviceCapabilities,
} from "#/domain/local-capabilities";
import { database } from "./database";
import { withdrawTrainingForChat } from "./training-consent";

/**
 * A user's computers running local chats (docs/local-execution.md). A row is
 * made when the signed-in desktop app pairs; the app then holds a device
 * identity (turn-box-grant.ts) the edge checks against this row on every
 * claim, so revoking a device stops it at once.
 */
export type LocalDeviceRow = {
	readonly id: string;
	readonly name: string;
	readonly platform: string | null;
	readonly version: string | null;
	readonly created_at: Date;
	readonly last_seen_at: Date | null;
	readonly running: number;
	/** What it last reported offering (local-capabilities.ts); null until it does. */
	readonly capabilities: DeviceCapabilities | null;
};

/** A device seen within this long is shown as online and can take new turns at once. */
export const DEVICE_ONLINE_MS = 60_000;

/** Whether a device's last heartbeat is recent enough to take a new turn now. */
export function deviceSeenRecently(lastSeen: Date | null, now = Date.now()) {
	return (
		lastSeen !== null && now - new Date(lastSeen).getTime() < DEVICE_ONLINE_MS
	);
}

/** Computers one account may hold at once (pairing is a signed-in page's call). */
export const MAX_ACTIVE_DEVICES = 20;

export class LocalDeviceLimit extends Error {
	constructor() {
		super(
			`You already have ${MAX_ACTIVE_DEVICES} computers. Remove one in Settings › This computer first.`,
		);
		this.name = "LocalDeviceLimit";
	}
}

/** Pairs a computer; throws LocalDeviceLimit when the account already holds MAX_ACTIVE_DEVICES. */
export async function createLocalDevice(input: {
	readonly userId: string;
	readonly name: string;
	readonly platform?: string;
	readonly version?: string;
}) {
	const id = randomUUID();
	const result = await database().query(
		`insert into local_device(id,user_id,name,platform,version,last_seen_at)
		 select $1,$2,$3,$4,$5,now()
		 where (select count(*) from local_device where user_id=$2 and revoked_at is null) < $6`,
		[
			id,
			input.userId,
			input.name.slice(0, 120) || "Computer",
			input.platform?.slice(0, 32) ?? null,
			input.version?.slice(0, 64) ?? null,
			MAX_ACTIVE_DEVICES,
		],
	);
	if (!result.rowCount) throw new LocalDeviceLimit();
	return id;
}

export async function listLocalDevices(
	userId: string,
): Promise<LocalDeviceRow[]> {
	const result = await database().query<LocalDeviceRow>(
		`select id,name,platform,version,created_at,last_seen_at,running,capabilities from local_device
		 where user_id=$1 and revoked_at is null order by created_at`,
		[userId],
	);
	// A stored value that no longer fits the shape is treated as not reported.
	return result.rows.map((row) => ({
		...row,
		capabilities: parseDeviceCapabilities(row.capabilities),
	}));
}

/** One of the user's computers with what it offers and when it was last seen; null when not theirs or revoked. */
export async function localDeviceOffer(userId: string, deviceId: string) {
	const result = await database().query<{
		id: string;
		name: string;
		last_seen_at: Date | null;
		capabilities: unknown;
	}>(
		`select id,name,last_seen_at,capabilities from local_device
		 where id=$1 and user_id=$2 and revoked_at is null`,
		[deviceId, userId],
	);
	const row = result.rows[0];
	return row
		? { ...row, capabilities: parseDeviceCapabilities(row.capabilities) }
		: null;
}

/**
 * A new chat may go to this computer, in this folder, on this model (from the
 * desktop app or any browser): the computer is the user's, was seen lately,
 * and offered the folder and the model. Throws a message the person can act on.
 */
export async function assertLocalPlaceAllowed(
	userId: string,
	place: { readonly deviceId: string; readonly folder: string },
	modelId: string,
	now = Date.now(),
) {
	const device = await localDeviceOffer(userId, place.deviceId);
	if (!device)
		throw new Error("That computer is not paired with your account.");
	if (!deviceSeenRecently(device.last_seen_at, now))
		throw new Error(
			`${device.name} is offline. Open ytimesy there, or pick another place.`,
		);
	const verdict = localPlaceAllowed(device.capabilities, place, modelId);
	if (!verdict.ok) throw new Error(verdict.reason);
}

/** The device is the user's and not revoked. */
export async function localDeviceActive(userId: string, deviceId: string) {
	const result = await database().query(
		"select 1 from local_device where id=$1 and user_id=$2 and revoked_at is null",
		[deviceId, userId],
	);
	return (result.rowCount ?? 0) > 0;
}

/** The app's heartbeat; false when the device was revoked (the app stops). */
export async function touchLocalDevice(
	userId: string,
	deviceId: string,
	input: {
		readonly running: number;
		readonly name?: string;
		readonly platform?: string;
		readonly version?: string;
		/** What this computer offers now; absent from an older app (the last report stays). */
		readonly capabilities?: DeviceCapabilities;
	},
) {
	const result = await database().query(
		`update local_device set last_seen_at=now(),running=$3,
		 name=coalesce($4,name),platform=coalesce($5,platform),version=coalesce($6,version),
		 capabilities=coalesce($7::jsonb,capabilities)
		 where id=$1 and user_id=$2 and revoked_at is null`,
		[
			deviceId,
			userId,
			input.running,
			input.name?.slice(0, 120) ?? null,
			input.platform?.slice(0, 32) ?? null,
			input.version?.slice(0, 64) ?? null,
			input.capabilities ? JSON.stringify(input.capabilities) : null,
		],
	);
	return (result.rowCount ?? 0) > 0;
}

export async function revokeLocalDevice(userId: string, deviceId: string) {
	const result = await database().query(
		"update local_device set revoked_at=now() where id=$1 and user_id=$2 and revoked_at is null",
		[deviceId, userId],
	);
	return (result.rowCount ?? 0) > 0;
}

/** Places a chat on one of the user's devices, in a folder there (before its first turn). */
export async function placeChatOnDevice(input: {
	readonly userId: string;
	readonly sessionId: string;
	readonly deviceId: string;
	readonly folder: string;
}) {
	const result = await database().query(
		`update agent_session s set execution_place='device',device_id=$3,device_folder=$4,updated_at=now()
		 where s.id=$1 and s.user_id=$2
		 and exists(select 1 from local_device d where d.id=$3 and d.user_id=$2 and d.revoked_at is null)`,
		[input.sessionId, input.userId, input.deviceId, input.folder],
	);
	if (!result.rowCount)
		throw new Error("That computer is not paired with your account.");
	await withdrawTrainingForChat(input.sessionId);
}

/**
 * Places a chat that never ran a turn on a computer: the app makes a new
 * chat when it opens, before its first message chooses where it runs. A chat
 * that already ran (in the cloud) keeps its place. False when it did not move.
 */
export async function placeNewChatOnDevice(input: {
	readonly userId: string;
	readonly sessionId: string;
	readonly deviceId: string;
	readonly folder: string;
}) {
	// A first local send that failed after the chat opened can leave turns of a
	// local model that never ran (one queued for an object, which has no login
	// for it, or failed): they do not count as the chat having run, and the
	// queued ones are cancelled so the chat can start again on the computer.
	const result = await database().query(
		`with eligible as (
		   select s.id from agent_session s
		   where s.id=$1 and s.user_id=$2 and s.execution_place='cloud'
		   and not exists(select 1 from api_turn t where t.session_id=s.id
		     and not (t.connection_revision like 'local:%' and t.state in ('queued','failed','cancelled')))
		   and exists(select 1 from local_device d where d.id=$3 and d.user_id=$2 and d.revoked_at is null)
		 ), stale as (
		   update api_turn set state='cancelled',updated_at=now()
		   where session_id in (select id from eligible) and state='queued'
		 )
		 update agent_session s set execution_place='device',device_id=$3,device_folder=$4,updated_at=now(),
		   turn_status=case when s.turn_status='running' then 'idle' else s.turn_status end
		 where s.id in (select id from eligible)`,
		[input.sessionId, input.userId, input.deviceId, input.folder],
	);
	return (result.rowCount ?? 0) > 0;
}

/**
 * A helper (subagent) of a local chat runs where its parent does: on the
 * same computer, in the same folder. A cloud parent's helper stays in the
 * cloud (nothing changes).
 */
export async function inheritDevicePlacement(
	userId: string,
	childId: string,
	parentId: string,
) {
	const result = await database().query(
		`update agent_session c set execution_place=p.execution_place,device_id=p.device_id,device_folder=p.device_folder
		 from agent_session p
		 where c.id=$1 and c.user_id=$3 and c.parent_session_id=p.id
		 and p.id=$2 and p.user_id=$3 and p.execution_place='device'`,
		[childId, parentId, userId],
	);
	const moved = (result.rowCount ?? 0) > 0;
	if (moved) await withdrawTrainingForChat(childId);
	return moved;
}

/**
 * A side chat runs where its parent does: same computer and folder for a chat
 * on a computer, the cloud for one that moved back. Not while its own turn
 * runs. A side chat that is on a computer is withdrawn from training like any
 * other local chat. True when its place changed.
 */
export async function followParentPlacement(
	userId: string,
	childId: string,
	parentId: string,
) {
	const result = await database().query<{ execution_place: string }>(
		`update agent_session c set execution_place=p.execution_place,
		   device_id=case when p.execution_place='device' then p.device_id else null end,
		   device_folder=case when p.execution_place='device' then p.device_folder else null end,
		   updated_at=now()
		 from agent_session p
		 where c.id=$1 and c.user_id=$3 and c.parent_session_id=p.id
		 and p.id=$2 and p.user_id=$3
		 and c.turn_status is distinct from 'running'
		 and (c.execution_place is distinct from p.execution_place
		   or c.device_id is distinct from p.device_id
		   or c.device_folder is distinct from p.device_folder)
		 returning c.execution_place`,
		[childId, parentId, userId],
	);
	if (!result.rowCount) return false;
	if (result.rows[0]?.execution_place === "device")
		await withdrawTrainingForChat(childId);
	return true;
}

/**
 * Which of these chats are local for privacy: placed on a computer now, or
 * once ran a turn there (its history holds that computer's output). The cloud
 * model of Y² and of peer reads never gets their content
 * (docs/local-execution.md, "Y² and local chats"). Ids not the user's are
 * never returned.
 */
export async function localChatIds(
	userId: string,
	ids: readonly string[],
): Promise<Set<string>> {
	if (!ids.length) return new Set();
	const result = await database().query<{ id: string }>(
		`select s.id::text as id from agent_session s
		 where s.user_id=$1 and s.id::text = any($2::text[])
		 and (s.execution_place='device'
		   or exists(select 1 from api_turn d where d.session_id=s.id and d.executor='device'))`,
		[userId, [...ids]],
	);
	return new Set(result.rows.map((row) => row.id));
}

/** Moves a local chat to the cloud: its next turn runs on a VM (docs/local-execution.md). */
export async function placeChatInCloud(
	userId: string,
	sessionId: string,
	/** The branch the computer pushed: the cloud chat continues on it. */
	branch?: string,
) {
	const result = await database().query(
		`update agent_session set execution_place='cloud',device_id=null,updated_at=now(),
		 selected_branch=coalesce($3,selected_branch),working_branch=coalesce($3,working_branch)
		 where id=$1 and user_id=$2 and execution_place='device'
		 and turn_status is distinct from 'running'`,
		[sessionId, userId, branch ?? null],
	);
	return (result.rowCount ?? 0) > 0;
}

/** Where a chat runs: the cloud, or a device (and its folder there). */
export async function chatPlacement(userId: string, sessionId: string) {
	const result = await database().query<{
		execution_place: "cloud" | "device";
		device_id: string | null;
		device_folder: string | null;
	}>(
		"select execution_place,device_id,device_folder from agent_session where id=$1 and user_id=$2",
		[sessionId, userId],
	);
	const row = result.rows[0];
	if (!row) return null;
	return row.execution_place === "device"
		? {
				place: "device" as const,
				deviceId: row.device_id,
				folder: row.device_folder,
			}
		: { place: "cloud" as const };
}
