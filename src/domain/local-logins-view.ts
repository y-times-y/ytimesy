/**
 * Settings › This computer › Models: the logins the app found on this
 * computer (presence and versions only), one row each with its status and,
 * when it can be used, a one-click "Use it".
 */
import type { LocalChatsState, LocalLoginSource } from "./desktop-bridge";
import type { LocalProvider } from "./local-route";

export type FoundLoginRow = {
	readonly key: string;
	readonly title: string;
	readonly status: string;
	/** Present when "Use it" can take this login. */
	readonly use?: LocalLoginSource;
};

export function foundLoginRows(
	logins: LocalChatsState["logins"],
	inUse: readonly LocalProvider[],
): FoundLoginRow[] {
	if (!logins) return [];
	const rows: FoundLoginRow[] = [];
	const codex = logins.codexCli;
	if (!inUse.includes("codex") && (codex.version || codex.login)) {
		const name = codex.version ? `Codex CLI ${codex.version}` : "Codex CLI";
		rows.push(
			codex.login
				? {
						key: "codex-cli",
						title: "ChatGPT plan (Codex CLI)",
						status: `${name} is signed in on this computer.`,
						use: "codex-cli",
					}
				: {
						key: "codex-cli",
						title: "ChatGPT plan (Codex CLI)",
						status: `${name} found. Run codex login first.`,
					},
		);
	}
	if (!inUse.includes("xai")) {
		if (logins.xaiEnvKey)
			rows.push({
				key: "xai-env",
				title: "xAI key (environment)",
				status: "An xAI key is set on this computer.",
				use: "xai-env",
			});
		if (logins.grokCli.version || logins.grokCli.login)
			rows.push({
				key: "grok-cli",
				title: "Grok CLI",
				status: logins.grokCli.login
					? "Signed in, but a Grok login cannot be reused yet. Add an xAI key."
					: "Found, not signed in. Add an xAI key to use Grok.",
			});
	}
	return rows;
}
