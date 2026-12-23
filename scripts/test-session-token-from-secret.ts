/**
 * The test account's capability token (docs/testing-live.md) for the
 * after-deploy check, worked out from the production env file the deploy
 * already has, so no one stores a second secret and a revoked version
 * (YTIMESY_TEST_SESSION_TOKEN_VERSION) is followed by itself:
 *
 *   PRODUCTION_ENV_FILE=... node --import tsx scripts/test-session-token-from-secret.ts
 *
 * Runs in a GitHub step of its own: it masks the token in every later log line,
 * then hands on the token alone (the step output `token`), never the signing
 * root. Without the env file it writes no token, and the check says it is skipped.
 */
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { deriveTestSessionToken } from "../src/domain/test-account";
import { parseProductionEnvSecret } from "./production-env-secret";

const plain = (value: string | undefined) =>
	value?.replace(/^(["'])(.*)\1$/, "$2");

/** The token scripts/deploy-production.ts stores the hash of; null without a usable signing root. */
export function testSessionTokenFromSecret(text: string): string | null {
	const entries = parseProductionEnvSecret(text);
	const root = plain(entries.get("BETTER_AUTH_SECRET"));
	if (!root || root.length < 32) return null;
	return deriveTestSessionToken(
		root,
		plain(entries.get("YTIMESY_TEST_SESSION_TOKEN_VERSION")) || "1",
	);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const output = process.env.GITHUB_OUTPUT;
	const token = testSessionTokenFromSecret(
		process.env.PRODUCTION_ENV_FILE ?? "",
	);
	if (!output) {
		console.error("Runs in a GitHub step only (GITHUB_OUTPUT is not set).");
		process.exit(2);
	}
	if (token) {
		// The mask comes first: nothing after this line can show the token.
		console.log(`::add-mask::${token}`);
		appendFileSync(output, `token=${token}\n`);
		console.log("The test account's key is ready.");
	} else
		console.log(
			"::warning::The production env file has no usable signing key, so the test account's key could not be worked out.",
		);
}
