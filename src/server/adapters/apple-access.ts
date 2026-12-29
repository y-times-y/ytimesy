import {
	type AppleSettings,
	appleSettings,
	revokeAppleAccess,
} from "../auth/apple-sign-in";
import { unseal } from "../auth/token-vault";
import { serverConfig } from "../config";
import { database } from "./database";

/**
 * Reads the account's Apple token before its rows go, and returns what ends
 * the app's access at Apple. Null when the account never signed in with Apple
 * or no token was kept. Throws when the token cannot be read.
 */
export async function appleAccessOf(
	userId: string,
): Promise<(() => Promise<void>) | null> {
	const result = await database().query<{ refreshToken: string | null }>(
		'select "refreshToken" from auth_account where "userId"=$1 and "providerId"=\'apple\' and "refreshToken" is not null',
		[userId],
	);
	const sealed = result.rows[0]?.refreshToken;
	if (!sealed) return null;
	const settings: AppleSettings | null = appleSettings(serverConfig());
	if (!settings) throw new Error("Sign in with Apple is not configured.");
	const token = await unseal(sealed);
	return () => revokeAppleAccess(settings, token);
}
