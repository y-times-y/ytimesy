/**
 * What logins this computer already has (docs/local-execution.md, "Logins"):
 * the Codex and Grok CLIs and an xAI key in the environment. Detection keeps
 * NO token: only whether a CLI answers `--version` and whether its login file
 * exists (for Grok, whether it holds a login we can use, read in memory and
 * dropped). A login is taken only by adopt*, after the user clicks "Use it",
 * and then goes straight to the keychain store; nothing here is sent anywhere.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LocalProvider } from "../../../../src/domain/local-route.ts";
import { managedAuth } from "../../../../src/server/auth/codex-managed-auth.ts";
import { xaiTokenExpiresAt } from "../../../../src/server/auth/xai-oauth.ts";
import {
	grokCliLogin,
	refreshXaiLogin,
	xaiLoginJson,
} from "../../../../src/server/jobs/device-xai.ts";

export type DetectedLogins = {
	/** The Codex CLI (its version) and whether it has a login file. */
	readonly codexCli: {
		readonly version: string | null;
		readonly login: boolean;
	};
	/**
	 * The Grok CLI (its version), whether it has a login we can use, and
	 * whether it has a login file that we cannot (an API-key login, no refresh
	 * token).
	 */
	readonly grokCli: {
		readonly version: string | null;
		readonly login: boolean;
		readonly unusable?: boolean;
	};
	/** An xAI key is set in this app's environment. */
	readonly xaiEnvKey: boolean;
};

function cliVersion(
	bin: string,
	env: NodeJS.ProcessEnv,
	run: typeof execFile,
): Promise<string | null> {
	return new Promise((resolve) => {
		try {
			run(
				bin,
				["--version"],
				{
					env,
					timeout: 10_000,
					windowsHide: true,
					shell: process.platform === "win32",
				},
				(error, stdout) => {
					if (error) return resolve(null);
					const match = /\d+\.\d+\.\d+[^\s]*/.exec(String(stdout));
					resolve(match?.[0]?.slice(0, 40) ?? "installed");
				},
			);
		} catch {
			resolve(null);
		}
	});
}

export async function detectLogins(
	input: {
		readonly env?: NodeJS.ProcessEnv;
		readonly home?: string;
		readonly run?: typeof execFile;
		readonly exists?: (file: string) => boolean;
		/** Reads the Grok CLI's login file (null: none); only its usability is kept. */
		readonly readGrokLogin?: (file: string) => string | null;
	} = {},
): Promise<DetectedLogins> {
	const env = input.env ?? process.env;
	const home = input.home ?? env.HOME ?? env.USERPROFILE ?? os.homedir();
	const run = input.run ?? execFile;
	const exists = input.exists ?? ((file: string) => fs.existsSync(file));
	const readGrok =
		input.readGrokLogin ??
		((file: string) => {
			try {
				return fs.readFileSync(file, "utf8");
			} catch {
				return null;
			}
		});
	const grokFile = path.join(home, ".grok", "auth.json");
	const grokPresent = exists(grokFile);
	const grokRaw = grokPresent ? readGrok(grokFile) : null;
	const [codex, grok] = await Promise.all([
		cliVersion("codex", env, run),
		cliVersion("grok", env, run),
	]);
	return {
		codexCli: {
			version: codex,
			login: exists(path.join(home, ".codex", "auth.json")),
		},
		grokCli: {
			version: grok,
			...grokLoginState(grokPresent, grokRaw),
		},
		xaiEnvKey: Boolean(env.XAI_API_KEY?.trim()),
	};
}

/** Whether the Grok CLI's login file holds a login to use; the file's text is dropped here. */
function grokLoginState(present: boolean, raw: string | null) {
	if (!present) return { login: false };
	let usable = false;
	try {
		usable = raw !== null && grokCliLogin(JSON.parse(raw)) !== null;
	} catch {
		usable = false;
	}
	return usable ? { login: true } : { login: false, unusable: true };
}

/** Providers a found login could serve that are not in use yet (ids only). */
export function detectedProviders(
	logins: DetectedLogins,
	inUse: readonly LocalProvider[],
): LocalProvider[] {
	const found: LocalProvider[] = [];
	if (logins.codexCli.login) found.push("codex");
	if (logins.grokCli.login || logins.xaiEnvKey) found.push("xai");
	return found.filter((provider) => !inUse.includes(provider));
}

/**
 * The Codex CLI's ChatGPT login (~/.codex/auth.json), for the keychain store
 * the app's own sign-in uses. Called only when the user chose "Use it".
 */
export function adoptCodexCliLogin(
	home: string,
	readFile: (file: string) => string = (file) => fs.readFileSync(file, "utf8"),
) {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFile(path.join(home, ".codex", "auth.json")));
	} catch {
		throw new Error("Could not read the Codex login on this computer.");
	}
	try {
		return managedAuth(parsed);
	} catch {
		throw new Error(
			"The Codex CLI is not signed in with a ChatGPT plan. Run `codex login` first.",
		);
	}
}

/** The xAI key set in the environment, for the keychain. Called on "Use it". */
export function adoptXaiEnvKey(env: NodeJS.ProcessEnv = process.env) {
	const key = env.XAI_API_KEY?.trim();
	if (!key) throw new Error("No xAI key is set on this computer.");
	return key;
}

/**
 * The Grok CLI's xAI sign-in (~/.grok/auth.json) as the stored login JSON for
 * the keychain. An access token that has expired is renewed now, so a login
 * xAI no longer accepts is said at "Use it" and not at the first chat
 * (a login still fresh is left alone: renewing may retire the CLI's copy).
 */
export async function adoptGrokCliLogin(
	home: string,
	deps: {
		readonly readFile?: (file: string) => string;
		readonly refresh?: typeof refreshXaiLogin;
		readonly now?: number;
	} = {},
): Promise<string> {
	const readFile = deps.readFile ?? ((file) => fs.readFileSync(file, "utf8"));
	let login: ReturnType<typeof grokCliLogin>;
	try {
		login = grokCliLogin(
			JSON.parse(readFile(path.join(home, ".grok", "auth.json"))),
		);
	} catch {
		throw new Error("Could not read the Grok login on this computer.");
	}
	if (!login)
		throw new Error(
			"The Grok CLI has no sign-in to reuse. Run `grok login`, then try again.",
		);
	if (login.expiresAt > (deps.now ?? Date.now()) + 5 * 60_000)
		return xaiLoginJson(login);
	const tokens = await (deps.refresh ?? refreshXaiLogin)(login.refreshToken);
	return xaiLoginJson({
		accessToken: tokens.access_token,
		refreshToken: tokens.refresh_token ?? login.refreshToken,
		expiresAt: xaiTokenExpiresAt(tokens, deps.now),
	});
}
