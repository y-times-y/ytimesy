import { randomUUID } from "node:crypto";
import { sameRepository } from "#/domain/chat-place-toggle";
import { neutralChatLabel } from "#/domain/content-home";
import { HUB_ONLINE_WINDOW_MS } from "#/domain/device-hub-protocol";
import {
	type DeviceCapabilities,
	localPlaceAllowed,
	parseDeviceCapabilities,
	storedCapabilities,
} from "#/domain/local-capabilities";
import {
	CHATS_CLOSED_REFUSAL,
	chatsClosedToCaller,
	FORK_ORIGIN_REQUEST_ID,
	isExistingChatOnDevice,
	REMOTE_STARTS_REFUSAL,
} from "#/domain/remote-starts";
import {
	localFirstEnabledFor,
	localOnlyEnabledFor,
} from "#/domain/turn-executor";
import { captureServerAnalytics } from "./analytics";
import { callerDeviceId } from "./caller-device";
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
	/** Whether the person's other devices may start chats here (off by default). */
	readonly remote_starts: boolean;
	/** Whether the hub holds this computer's standing socket (the hub writes it). */
	readonly hub_connected: boolean;
	/** Whether other devices may read this computer's chats live (on by default). */
	readonly remote_reads: boolean;
};

/** A device seen within this long is shown as online and can take new turns at once. */
export const DEVICE_ONLINE_MS = 60_000;

/**
 * Whether a device is online: its last heartbeat is recent (the 60 s HTTP
 * heartbeat), or the hub holds its socket and has written presence within
 * the hub window (the hub writes only on a change and every few minutes,
 * docs/design/local-first-chats.md 3.5).
 */
export function deviceSeenRecently(
	lastSeen: Date | null,
	now = Date.now(),
	hubConnected = false,
) {
	if (lastSeen === null) return false;
	const age = now - new Date(lastSeen).getTime();
	return age < DEVICE_ONLINE_MS || (hubConnected && age < HUB_ONLINE_WINDOW_MS);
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

const COMPUTER_KEY =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Postgres: the column is not there yet (the migration has not run). */
const UNDEFINED_COLUMN = "42703";

const missingColumn = (error: unknown) =>
	(error as { code?: string } | null)?.code === UNDEFINED_COLUMN;

/** That a computer was paired, never its name or key. */
function noteComputerConnected(userId: string, deviceId: string) {
	void captureServerAnalytics(
		userId,
		"computer_connected",
		{},
		{ key: deviceId, timestamp: new Date() },
	);
}

/**
 * Pairs a computer; throws LocalDeviceLimit when the account already holds
 * MAX_ACTIVE_DEVICES. With the app's install key, a computer that is already
 * active under that key is the SAME computer: its row is kept (name, platform
 * and version refreshed) and its id returned, so a computer that lost its
 * identity (changed signing keys, a reset) comes back as itself and does not
 * leave a second computer with a second Super agent. A removed computer is
 * never matched. A database without the column pairs as before.
 */
export async function createLocalDevice(input: {
	readonly userId: string;
	readonly name: string;
	readonly platform?: string;
	readonly version?: string;
	readonly computerKey?: string;
}) {
	const name = input.name.slice(0, 120) || "Computer";
	const platform = input.platform?.slice(0, 32) ?? null;
	const version = input.version?.slice(0, 64) ?? null;
	const key =
		input.computerKey && COMPUTER_KEY.test(input.computerKey)
			? input.computerKey.toLowerCase()
			: null;
	if (key) {
		try {
			const same = await database().query<{ id: string }>(
				`update local_device set name=$3,platform=$4,version=$5,last_seen_at=now()
				 where user_id=$1 and computer_key=$2 and revoked_at is null returning id`,
				[input.userId, key, name, platform, version],
			);
			const kept = same.rows[0]?.id;
			if (kept) return kept;
			const id = randomUUID();
			const made = await database().query(
				`insert into local_device(id,user_id,name,platform,version,computer_key,last_seen_at)
				 select $1,$2,$3,$4,$5,$7,now()
				 where (select count(*) from local_device where user_id=$2 and revoked_at is null) < $6`,
				[id, input.userId, name, platform, version, MAX_ACTIVE_DEVICES, key],
			);
			if (!made.rowCount) throw new LocalDeviceLimit();
			noteComputerConnected(input.userId, id);
			return id;
		} catch (error) {
			if (!missingColumn(error)) throw error;
		}
	}
	const id = randomUUID();
	const result = await database().query(
		`insert into local_device(id,user_id,name,platform,version,last_seen_at)
		 select $1,$2,$3,$4,$5,now()
		 where (select count(*) from local_device where user_id=$2 and revoked_at is null) < $6`,
		[id, input.userId, name, platform, version, MAX_ACTIVE_DEVICES],
	);
	if (!result.rowCount) throw new LocalDeviceLimit();
	noteComputerConnected(input.userId, id);
	return id;
}

/**
 * Binds the app's install key to a computer that has none yet (an identity
 * renewal does it, so computers paired before the key existed join in). Never
 * replaces a key, and does nothing when another active computer of the account
 * already holds this key or the database has no column yet.
 */
export async function bindComputerKey(
	userId: string,
	deviceId: string,
	computerKey: string,
) {
	if (!COMPUTER_KEY.test(computerKey)) return false;
	try {
		const result = await database().query(
			`update local_device d set computer_key=$3
			 where d.id=$1 and d.user_id=$2 and d.revoked_at is null and d.computer_key is null
			 and not exists (select 1 from local_device o where o.user_id=$2 and o.computer_key=$3 and o.revoked_at is null)`,
			[deviceId, userId, computerKey.toLowerCase()],
		);
		return (result.rowCount ?? 0) > 0;
	} catch (error) {
		if (missingColumn(error)) return false;
		throw error;
	}
}

export async function listLocalDevices(
	userId: string,
): Promise<LocalDeviceRow[]> {
	const result = await database().query<LocalDeviceRow>(
		`select id,name,platform,version,created_at,last_seen_at,running,capabilities,remote_starts,hub_connected,remote_reads from local_device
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
		hub_connected: boolean;
		capabilities: unknown;
	}>(
		`select id,name,last_seen_at,hub_connected,capabilities from local_device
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
	// A new chat from a browser, a phone or another computer is a remote
	// start (remote-starts.ts); work with no request is not checked here.
	const caller = await callerDeviceId(userId);
	if (caller !== undefined && caller !== place.deviceId) {
		const access = await deviceRemoteAccess(userId, place.deviceId);
		if (
			chatsClosedToCaller({
				deviceId: place.deviceId,
				remoteReads: access?.reads,
				callerDeviceId: caller,
			})
		)
			throw new Error(CHATS_CLOSED_REFUSAL);
		if (!access?.starts) throw new Error(REMOTE_STARTS_REFUSAL);
	}
	if (!deviceSeenRecently(device.last_seen_at, now, device.hub_connected))
		throw new Error(
			`${device.name} is offline. Open ytimesy there, or pick another place.`,
		);
	const verdict = localPlaceAllowed(device.capabilities, place, modelId);
	if (!verdict.ok) throw new Error(verdict.reason);
}

/**
 * What the person's other devices may do on this computer: start chats
 * (`starts`), use the chats there (`reads`); null when the computer is not
 * theirs or was removed.
 */
export async function deviceRemoteAccess(
	userId: string,
	deviceId: string,
): Promise<{ starts: boolean; reads: boolean } | null> {
	const result = await database().query<{ starts: boolean; reads: boolean }>(
		"select remote_starts as starts,remote_reads as reads from local_device where id=$1 and user_id=$2 and revoked_at is null",
		[deviceId, userId],
	);
	return result.rows[0] ?? null;
}

/** Whether the person's other devices may start chats on this computer; null when not theirs or removed. */
export async function deviceRemoteStarts(
	userId: string,
	deviceId: string,
): Promise<boolean | null> {
	return (await deviceRemoteAccess(userId, deviceId))?.starts ?? null;
}

/** The computer a chat lives on when it closed its chats to other devices; null for any other chat. */
export async function chatComputerClosed(userId: string, sessionId: string) {
	const result = await database().query<{ id: string }>(
		`select d.id from agent_session s
		 join local_device d on d.id=s.device_id and d.user_id=s.user_id and d.revoked_at is null
		 where s.id=$1 and s.user_id=$2 and s.execution_place='device' and not d.remote_reads`,
		[sessionId, userId],
	);
	return result.rows[0]?.id ?? null;
}

/** Turns "Let my other devices start chats here" on or off; false when it is not their live computer. */
export async function setDeviceRemoteStarts(
	userId: string,
	deviceId: string,
	allowed: boolean,
) {
	const result = await database().query(
		"update local_device set remote_starts=$3 where id=$1 and user_id=$2 and revoked_at is null",
		[deviceId, userId, allowed],
	);
	return (result.rowCount ?? 0) > 0;
}

/** Whether the computer was removed (revoked) by its owner: a removed one is never paired again silently. */
export async function localDeviceRevoked(userId: string, deviceId: string) {
	const result = await database().query(
		"select 1 from local_device where id=$1 and user_id=$2 and revoked_at is not null",
		[deviceId, userId],
	);
	return (result.rowCount ?? 0) > 0;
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
		/** Its sealing public key (base64url); absent: the published one stays. */
		readonly publicKey?: string;
		/**
		 * The hub holds its socket (the hub's own write). A plain heartbeat leaves the mark alone: it
		 * races the hub's write when the app starts, and only the hub (markDeviceOffline) clears it.
		 */
		readonly viaHub?: boolean;
	},
) {
	const result = await database().query<{
		name: string;
		old_name: string;
	}>(
		`update local_device set last_seen_at=now(),running=$3,
		 name=coalesce($4,name),platform=coalesce($5,platform),version=coalesce($6,version),
		 capabilities=coalesce($7::jsonb,capabilities),
		 public_key=coalesce($8,public_key),hub_connected=coalesce($9,hub_connected)
		 where id=$1 and user_id=$2 and revoked_at is null
		 returning name,(select l.name from local_device l where l.id=$1) as old_name`,
		[
			deviceId,
			userId,
			input.running,
			input.name?.slice(0, 120) ?? null,
			input.platform?.slice(0, 32) ?? null,
			input.version?.slice(0, 64) ?? null,
			input.capabilities
				? JSON.stringify(
						storedCapabilities(
							input.capabilities,
							// On both rollouts the server keeps no folder of the computer.
							localFirstEnabledFor(userId) && localOnlyEnabledFor(userId),
						),
					)
				: null,
			input.publicKey ?? null,
			input.viaHub === true ? true : null,
		],
	);
	const renamed = result.rows?.[0];
	// The neutral label of a chat whose content stays on this computer is its
	// name (local-first phase 3): a rename refreshes the labels.
	if (renamed && renamed.name !== renamed.old_name)
		await relabelDeviceChats(userId, deviceId, renamed.name).catch(() =>
			console.warn("A computer's chat labels were not refreshed."),
		);
	return (result.rowCount ?? 0) > 0;
}

/** Sets the neutral label ("Chat on <name>") of every chat on this computer whose content stays there. */
export async function relabelDeviceChats(
	userId: string,
	deviceId: string,
	name: string,
) {
	await database().query(
		`update agent_session set title=$3,updated_at=now()
		 where user_id=$1 and device_id=$2 and content_home='device' and title <> $3`,
		[userId, deviceId, neutralChatLabel(name)],
	);
}

/**
 * The hub's last word on a computer that is gone (no socket for its grace
 * period): offline at once, not after the heartbeat window.
 */
export async function markDeviceOffline(userId: string, deviceId: string) {
	await database().query(
		`update local_device set hub_connected=false,
		 last_seen_at=least(coalesce(last_seen_at, now()), now() - make_interval(secs => $3))
		 where id=$1 and user_id=$2`,
		[deviceId, userId, DEVICE_ONLINE_MS / 1000 + 1],
	);
}

/** Whether other devices may read this computer's chats live (on by default); null when not theirs or removed. */
export async function deviceRemoteReads(userId: string, deviceId: string) {
	const result = await database().query<{ remote_reads: boolean }>(
		"select remote_reads from local_device where id=$1 and user_id=$2 and revoked_at is null",
		[deviceId, userId],
	);
	return result.rows[0] ? result.rows[0].remote_reads : null;
}

/** Turns "Let my other devices read chats on this computer" on or off; false when it is not their live computer. */
export async function setDeviceRemoteReads(
	userId: string,
	deviceId: string,
	allowed: boolean,
) {
	const result = await database().query(
		"update local_device set remote_reads=$3 where id=$1 and user_id=$2 and revoked_at is null",
		[deviceId, userId, allowed],
	);
	return (result.rowCount ?? 0) > 0;
}

/** What a live read needs to know about the computer: its setting, whether it is online, its sealing key. */
export async function deviceForLiveRead(userId: string, deviceId: string) {
	const result = await database().query<{
		remote_reads: boolean;
		hub_connected: boolean;
		last_seen_at: Date | null;
		public_key: string | null;
	}>(
		`select remote_reads,hub_connected,last_seen_at,public_key from local_device
		 where id=$1 and user_id=$2 and revoked_at is null`,
		[deviceId, userId],
	);
	const row = result.rows[0];
	if (!row) return null;
	return {
		remoteReads: row.remote_reads,
		online: deviceSeenRecently(row.last_seen_at, Date.now(), row.hub_connected),
		publicKey: row.public_key,
	};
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
		 where s.id=$1 and s.user_id=$2 and s.chat_role is null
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
		   where s.id=$1 and s.user_id=$2 and s.execution_place='cloud' and s.chat_role is null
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

/**
 * Which of these are chats of this account's project that never ran on a
 * computer: the only ones a turn server's Super agent may read. The opposite
 * of localChatIds, so an id that is not named (another account's, another
 * project's, unknown) stays closed.
 */
export async function cloudThreadIds(
	userId: string,
	projectId: string,
	ids: readonly string[],
): Promise<string[]> {
	if (!ids.length) return [];
	const result = await database().query<{ id: string }>(
		`select s.id::text as id from agent_session s
		 where s.user_id=$1 and s.project_id::text=$2 and s.id::text = any($3::text[])
		 and s.execution_place is distinct from 'device'
		 and not exists(select 1 from api_turn d where d.session_id=s.id and d.executor='device')`,
		[userId, projectId, [...ids]],
	);
	return result.rows.map((row) => row.id);
}

/** Moves a local chat to the cloud: its next turn runs on a VM (docs/local-execution.md). */
export async function placeChatInCloud(
	userId: string,
	sessionId: string,
	/** The branch the computer pushed: the cloud chat continues on it. */
	branch?: string,
) {
	const result = await database().query(
		`update agent_session set execution_place='cloud',device_id=null,device_adopt_branch=null,updated_at=now(),
		 selected_branch=coalesce($3,selected_branch),working_branch=coalesce($3,working_branch)
		 where id=$1 and user_id=$2 and execution_place='device' and chat_role is null
		 and turn_status is distinct from 'running'`,
		[sessionId, userId, branch ?? null],
	);
	return (result.rowCount ?? 0) > 0;
}

/** Where a chat's content lives (null: no such chat). */
export async function chatContentHome(userId: string, sessionId: string) {
	const result = await database().query<{ content_home: "account" | "device" }>(
		"select content_home from agent_session where id=$1 and user_id=$2",
		[sessionId, userId],
	);
	return result.rows[0]?.content_home ?? null;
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

/**
 * Whether this chat already lives on this computer as a top-level chat, so a
 * message into it is a follow-up and not a new chat (remote-starts.ts).
 */
export async function chatIsExistingOnDevice(
	userId: string,
	sessionId: string,
	deviceId: string,
) {
	const result = await database().query<{
		execution_place: string;
		device_id: string | null;
		chat_role: string | null;
		parent_session_id: string | null;
		forked_here: boolean;
	}>(
		"select execution_place,device_id::text as device_id,chat_role,parent_session_id::text as parent_session_id,exists(select 1 from agent_task_command_receipt r where r.parent_session_id=agent_session.id and r.request_id=$3) as forked_here from agent_session where id=$1 and user_id=$2",
		[sessionId, userId, FORK_ORIGIN_REQUEST_ID],
	);
	const row = result.rows[0];
	return isExistingChatOnDevice(
		{
			found: Boolean(row),
			executionPlace: row?.execution_place,
			chatDeviceId: row?.device_id,
			chatRole: row?.chat_role,
			parentSessionId: row?.parent_session_id,
			forkedHere: row?.forked_here,
		},
		deviceId,
	);
}

/** Why a cloud chat could not move to a computer; the message is shown to the person. */
export class MoveToDeviceRefused extends Error {
	constructor(
		readonly code:
			| "not_found"
			| "not_cloud"
			| "running"
			| "no_branch"
			| "not_pushed"
			| "no_device"
			| "offline"
			| "no_folder"
			| "no_repository",
		message: string,
	) {
		super(message);
		this.name = "MoveToDeviceRefused";
	}
}

/**
 * Moves a cloud chat to one of the user's computers, in a folder whose git
 * remote is the chat's repository (docs/local-execution.md). Refuses, with a
 * reason, while a turn runs or is queued, when the chat's work is not pushed
 * (the computer builds its worktree from the remote, so nothing may be left
 * only on the cloud machine), or when the computer is not the user's, is
 * offline, or did not offer a matching folder. The computer makes the
 * worktree on the chat's branch before its first turn (adoptCloudBranch);
 * `device_adopt_branch` tells it which branch. The chat becomes private: never
 * training data, past turns included.
 */
export async function moveChatToDevice(input: {
	readonly userId: string;
	readonly sessionId: string;
	readonly deviceId: string;
	readonly folder: string;
	/** True when the app on that computer already made the worktree. */
	readonly adopted?: boolean;
	readonly now?: number;
}) {
	const chat = await database().query<{
		execution_place: string;
		working_branch: string | null;
		turn_status: string | null;
		repository: string | null;
		unpushed: boolean;
	}>(
		`select s.execution_place,s.working_branch,s.turn_status,p.full_name as repository,
		   exists (select 1 from agent_session_item n
		     where n.session_id=s.id and n.kind='notice'
		       and (n.item->>'message' like 'Changes are committed in this chat but were not pushed%'
		         or n.item->>'message' like 'Changes stay in this chat but were not committed%')
		       and n.position > coalesce((select max(o.position) from agent_session_item o
		         where o.session_id=s.id and o.kind='notice'
		           and o.item->'pullRequest'->>'state'='opened'),-1)) as unpushed
		 from agent_session s left join project p on p.id::text=s.project_id::text
		 where s.id=$1 and s.user_id=$2 and s.parent_session_id is null
		   and s.chat_role is null`,
		[input.sessionId, input.userId],
	);
	const row = chat.rows[0];
	if (!row)
		throw new MoveToDeviceRefused("not_found", "This chat is not available.");
	if (row.execution_place !== "cloud")
		throw new MoveToDeviceRefused(
			"not_cloud",
			"This chat is already on a computer.",
		);
	if (row.turn_status === "running")
		throw new MoveToDeviceRefused(
			"running",
			"Stop the running turn before moving the chat.",
		);
	if (!row.repository)
		throw new MoveToDeviceRefused(
			"no_repository",
			"This project has no GitHub repository.",
		);
	if (!row.working_branch)
		throw new MoveToDeviceRefused(
			"no_branch",
			"This chat has no branch on GitHub yet. Let it finish a turn first.",
		);
	if (row.unpushed)
		throw new MoveToDeviceRefused(
			"not_pushed",
			"This chat's latest work is not pushed to GitHub, so it would be lost. Push it from the cloud chat first.",
		);
	const device = await localDeviceOffer(input.userId, input.deviceId);
	if (!device)
		throw new MoveToDeviceRefused(
			"no_device",
			"That computer is not paired with your account.",
		);
	if (!deviceSeenRecently(device.last_seen_at, input.now, device.hub_connected))
		throw new MoveToDeviceRefused(
			"offline",
			`${device.name} is offline. Open ytimesy there, or pick another computer.`,
		);
	const offered = device.capabilities?.folders.find(
		(folder) => folder.path === input.folder,
	);
	if (!offered?.repo || !sameRepository(offered.repo, row.repository))
		throw new MoveToDeviceRefused(
			"no_folder",
			"Add this project's folder on this computer.",
		);
	const moved = await database().query(
		`update agent_session s set execution_place='device',device_id=$3,device_folder=$4,
		   device_adopt_branch=$5,turn_status='idle',updated_at=now()
		 where s.id=$1 and s.user_id=$2 and s.execution_place='cloud'
		 and s.turn_status is distinct from 'running'
		 and not exists(select 1 from api_turn t where t.session_id=s.id and t.state in ('queued','running'))`,
		[
			input.sessionId,
			input.userId,
			input.deviceId,
			input.folder,
			input.adopted ? null : row.working_branch,
		],
	);
	if (!moved.rowCount)
		throw new MoveToDeviceRefused(
			"running",
			"Stop the running turn before moving the chat.",
		);
	await withdrawTrainingForChat(input.sessionId);
	return { branch: row.working_branch };
}

/** The cloud branch a computer still has to fetch for this chat; null once it has (or never needed to). */
export async function deviceAdoptBranch(userId: string, sessionId: string) {
	const result = await database().query<{ device_adopt_branch: string | null }>(
		"select device_adopt_branch from agent_session where id=$1 and user_id=$2",
		[sessionId, userId],
	);
	return result.rows[0]?.device_adopt_branch ?? null;
}

/** The computer made the chat's worktree: nothing left to fetch. */
export async function clearDeviceAdoptBranch(
	userId: string,
	sessionId: string,
) {
	await database().query(
		"update agent_session set device_adopt_branch=null where id=$1 and user_id=$2",
		[sessionId, userId],
	);
}

/**
 * The computers' side of Y² (docs/local-execution.md, "Y² and local chats"):
 * what the Super agent set of a project is made from. Reads only.
 */

/** A computer that runs threads of a project: its newest thread's folder there. */
export type ProjectComputer = {
	readonly deviceId: string;
	readonly name: string;
	readonly capabilities: DeviceCapabilities | null;
	/** The project's newest root thread on this computer: its folder; null when it has none. */
	readonly folder: string | null;
};

/** The user's computers (not removed) that run a live root thread of this project, each with its newest thread's folder. */
export async function projectComputers(
	userId: string,
	projectId: string,
): Promise<ProjectComputer[]> {
	const result = await database().query<{
		device_id: string;
		name: string;
		capabilities: unknown;
		device_folder: string | null;
	}>(
		`select distinct on (c.device_id) c.device_id::text as device_id,d.name,d.capabilities,c.device_folder
		 from agent_session c join local_device d on d.id=c.device_id and d.user_id=c.user_id
		 where c.user_id=$1 and c.project_id::text=$2 and c.chat_role is null
		   and c.parent_session_id is null and c.archived_at is null
		   and c.execution_place='device' and c.device_folder is not null and d.revoked_at is null
		 order by c.device_id,c.updated_at desc`,
		[userId, projectId],
	);
	return result.rows.map((row) => ({
		deviceId: row.device_id,
		name: row.name,
		capabilities: parseDeviceCapabilities(row.capabilities),
		folder: row.device_folder,
	}));
}

/**
 * The computer a desktop app most likely runs on: the user's most recently
 * seen computer, if it is online. The server cannot see which one the app is;
 * a person with one paired computer (the usual case) gets the right one.
 */
export async function newestOnlineComputer(userId: string, now = Date.now()) {
	const result = await database().query<{
		id: string;
		name: string;
		last_seen_at: Date | null;
		hub_connected: boolean;
		capabilities: unknown;
	}>(
		`select id::text as id,name,last_seen_at,hub_connected,capabilities from local_device
		 where user_id=$1 and revoked_at is null and last_seen_at is not null
		 order by last_seen_at desc limit 1`,
		[userId],
	);
	const row = result.rows[0];
	if (!row || !deviceSeenRecently(row.last_seen_at, now, row.hub_connected))
		return null;
	return {
		deviceId: row.id,
		name: row.name,
		capabilities: parseDeviceCapabilities(row.capabilities),
	};
}

/** The project's newest root thread on this computer: its folder there (null when none). */
export async function projectThreadFolder(
	userId: string,
	projectId: string,
	deviceId: string,
): Promise<string | null> {
	const result = await database().query<{ device_folder: string }>(
		`select device_folder from agent_session
		 where user_id=$1 and project_id::text=$2 and device_id=$3 and chat_role is null
		   and parent_session_id is null and execution_place='device' and device_folder is not null
		 order by updated_at desc limit 1`,
		[userId, projectId, deviceId],
	);
	return result.rows[0]?.device_folder ?? null;
}

/** The local model last used on this computer (any chat of the user); null when none. */
export async function lastLocalModel(
	userId: string,
	deviceId: string,
): Promise<string | null> {
	const result = await database().query<{ listed_model_id: string }>(
		`select listed_model_id from agent_session
		 where user_id=$1 and device_id=$2 and listed_model_id like 'local/%'
		 order by updated_at desc limit 1`,
		[userId, deviceId],
	);
	return result.rows[0]?.listed_model_id ?? null;
}

/** The project's repositories, `owner/name`. */
export async function projectRepositoryNames(
	userId: string,
	projectId: string,
): Promise<string[]> {
	const result = await database().query<{ full_name: string }>(
		`select p.full_name from project p where p.id::text=$2 and p.user_id=$1
		 union select r.full_name from project_repository r join project p on p.id=r.project_id
		 where p.id::text=$2 and p.user_id=$1`,
		[userId, projectId],
	);
	return result.rows.map((row) => row.full_name);
}

/** Which of these chats run on this computer (ids not the user's are never returned). */
export async function deviceChatIds(
	userId: string,
	deviceId: string,
	ids: readonly string[],
): Promise<Set<string>> {
	if (!ids.length) return new Set();
	const result = await database().query<{ id: string }>(
		`select s.id::text as id from agent_session s
		 where s.user_id=$1 and s.device_id=$2 and s.execution_place='device'
		   and s.id::text = any($3::text[])`,
		[userId, deviceId, [...ids]],
	);
	return new Set(result.rows.map((row) => row.id));
}
