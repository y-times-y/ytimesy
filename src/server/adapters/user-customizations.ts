import {
	type AccountCustomizations,
	EMPTY_CUSTOMIZATIONS,
	parseCustomizations,
} from "#/domain/account-customizations";
import { database } from "./database";

/** The account's customizations (empty when it has none, or the stored row is unreadable). */
export async function readUserCustomizations(
	userId: string,
): Promise<AccountCustomizations> {
	const result = await database().query<{ bundle: unknown }>(
		"select bundle from user_customizations where user_id=$1",
		[userId],
	);
	return parseCustomizations(result.rows[0]?.bundle) ?? EMPTY_CUSTOMIZATIONS;
}

/** Replaces the account's bundle (the caller validated it with parseCustomizations). */
export async function saveUserCustomizations(
	userId: string,
	bundle: AccountCustomizations,
) {
	await database().query(
		`insert into user_customizations(user_id,bundle,updated_at) values($1,$2::jsonb,now())
		 on conflict(user_id) do update set bundle=excluded.bundle, updated_at=now()`,
		[userId, JSON.stringify(bundle)],
	);
}
