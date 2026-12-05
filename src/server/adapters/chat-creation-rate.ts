import { database } from "./database";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Same limits for every user (docs/limits.md); the settings exist so a load test can raise them. */
export function newChatLimits(env: NodeJS.ProcessEnv = process.env) {
	const read = (name: string, fallback: number, label: string) => {
		const value = Number(env[name] ?? fallback);
		if (!Number.isInteger(value) || value < 1 || value > 100_000)
			throw new Error(
				`New chats per ${label} must be a positive whole number.`,
			);
		return value;
	};
	return {
		perMinute: read("YTIMESY_USER_NEW_CHATS_PER_MINUTE", 6, "minute"),
		perHour: read("YTIMESY_USER_NEW_CHATS_PER_HOUR", 40, "hour"),
	};
}

export class NewChatRateLimitError extends Error {
	constructor(readonly retryAfterSeconds: number) {
		super(
			`Too many new chats. Try again in ${retryAfterSeconds} ${retryAfterSeconds === 1 ? "second" : "seconds"}.`,
		);
		this.name = "NewChatRateLimitError";
	}
}

/**
 * Takes one new-chat slot for the user, or throws NewChatRateLimitError.
 * One upsert, no advisory lock (works through the transaction pooler): the
 * update branch runs only while both fixed windows (minute, hour) still have
 * room, so a refused chat is not counted and no row is written for it.
 */
export async function takeNewChatSlot(userId: string, now = new Date()) {
	const { perMinute, perHour } = newChatLimits();
	const minuteStart = new Date(
		Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS,
	);
	const hourStart = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);
	const taken = await database().query(
		`/* takeNewChatSlot */ insert into chat_creation_rate as r(user_id,minute_start,minute_count,hour_start,hour_count)
		 values($1,$2,1,$3,1)
		 on conflict (user_id) do update set
		  minute_count = case when r.minute_start = excluded.minute_start then r.minute_count + 1 else 1 end,
		  minute_start = excluded.minute_start,
		  hour_count = case when r.hour_start = excluded.hour_start then r.hour_count + 1 else 1 end,
		  hour_start = excluded.hour_start
		 where (case when r.minute_start = excluded.minute_start then r.minute_count else 0 end) < $4
		  and (case when r.hour_start = excluded.hour_start then r.hour_count else 0 end) < $5
		 returning user_id`,
		[userId, minuteStart, hourStart, perMinute, perHour],
	);
	if (taken.rowCount) return;
	const row = (
		await database().query<{
			minute_start: Date;
			minute_count: number;
			hour_start: Date;
			hour_count: number;
		}>(
			"/* takeNewChatSlot */ select minute_start,minute_count,hour_start,hour_count from chat_creation_rate where user_id=$1",
			[userId],
		)
	).rows[0];
	const waits: number[] = [];
	if (row && row.minute_count >= perMinute)
		waits.push(
			new Date(row.minute_start).getTime() + MINUTE_MS - now.getTime(),
		);
	if (row && row.hour_count >= perHour)
		waits.push(new Date(row.hour_start).getTime() + HOUR_MS - now.getTime());
	const wait = waits.length ? Math.max(...waits) : MINUTE_MS;
	throw new NewChatRateLimitError(Math.max(1, Math.ceil(wait / 1000)));
}
