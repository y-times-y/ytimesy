import {
	type AccountCustomizations,
	EMPTY_CUSTOMIZATIONS,
	parseCustomizations,
} from "#/domain/account-customizations";
import type { PartChoices } from "#/domain/mod-parts";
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

/**
 * Replaces the account's bundle (the caller validated it with
 * parseCustomizations). The part choices stay unless the bundle carries its
 * own: the desktop app uploads its folder, which has none.
 */
export async function saveUserCustomizations(
	userId: string,
	bundle: AccountCustomizations,
) {
	await database().query(
		`insert into user_customizations(user_id,bundle,updated_at) values($1,$2::jsonb,now())
		 on conflict(user_id) do update set bundle=case
			 when excluded.bundle ? 'parts' or jsonb_typeof(user_customizations.bundle) <> 'object'
				 or not (user_customizations.bundle ? 'parts') then excluded.bundle
			 else excluded.bundle || jsonb_build_object('parts', user_customizations.bundle->'parts')
		 end, updated_at=now()`,
		[userId, JSON.stringify(bundle)],
	);
}

/** Saves only the part choices (validated with parsePartChoices), keeping the rest of the bundle. */
export async function saveUserPartChoices(
	userId: string,
	parts: PartChoices,
) {
	await database().query(
		`insert into user_customizations(user_id,bundle,updated_at)
		 values($1,jsonb_build_object('styles','[]'::jsonb,'parts',$2::jsonb),now())
		 on conflict(user_id) do update set bundle=case
			 when jsonb_typeof(user_customizations.bundle) = 'object'
				 then user_customizations.bundle || jsonb_build_object('parts',$2::jsonb)
			 else jsonb_build_object('styles','[]'::jsonb,'parts',$2::jsonb)
		 end, updated_at=now()`,
		[userId, JSON.stringify(parts)],
	);
}
