/**
 * The environment of the agent's commands on the user's computer, built from
 * an allow-list instead of the app's whole environment: a variable set for
 * the app (an API key for another tool, a session token, an Electron or Node
 * switch) must not reach every command the agent runs unless the user chose
 * it. What stays is what ordinary tools need: the path, home and user, the
 * locale and terminal, the temporary folder, git's identity and
 * configuration, proxies and certificates, the SSH agent, version managers
 * and package-manager settings, XDG folders, and Windows' own system
 * variables. Project secrets reach commands separately (`extraEnv`).
 */

const EXACT = new Set(
	[
		"PATH",
		"HOME",
		"USER",
		"LOGNAME",
		"SHELL",
		"LANG",
		"LANGUAGE",
		"TERM",
		"COLORTERM",
		"TZ",
		"TMPDIR",
		"TMP",
		"TEMP",
		"EDITOR",
		"VISUAL",
		"PAGER",
		"SSH_AUTH_SOCK",
		// Proxies and certificates (any case).
		"HTTP_PROXY",
		"HTTPS_PROXY",
		"ALL_PROXY",
		"NO_PROXY",
		"FTP_PROXY",
		"SSL_CERT_FILE",
		"SSL_CERT_DIR",
		"NODE_EXTRA_CA_CERTS",
		"REQUESTS_CA_BUNDLE",
		"CURL_CA_BUNDLE",
		// Toolchain locations.
		"NVM_DIR",
		"NVM_BIN",
		"NVM_INC",
		"FNM_DIR",
		"FNM_MULTISHELL_PATH",
		"VOLTA_HOME",
		"PNPM_HOME",
		"BUN_INSTALL",
		"DENO_DIR",
		"PYENV_ROOT",
		"PYENV_VERSION",
		"VIRTUAL_ENV",
		"CONDA_PREFIX",
		"RBENV_ROOT",
		"CARGO_HOME",
		"RUSTUP_HOME",
		"GOPATH",
		"GOROOT",
		"GOMODCACHE",
		"GOCACHE",
		"JAVA_HOME",
		"ANDROID_HOME",
		"ANDROID_SDK_ROOT",
		"DOCKER_HOST",
		"DOCKER_CONFIG",
		// Windows.
		"SYSTEMROOT",
		"SYSTEMDRIVE",
		"WINDIR",
		"COMSPEC",
		"PATHEXT",
		"USERPROFILE",
		"USERNAME",
		"USERDOMAIN",
		"HOMEDRIVE",
		"HOMEPATH",
		"APPDATA",
		"LOCALAPPDATA",
		"PROGRAMDATA",
		"PROGRAMFILES",
		"PROGRAMFILES(X86)",
		"PROGRAMW6432",
		"COMMONPROGRAMFILES",
		"COMPUTERNAME",
		"OS",
		"NUMBER_OF_PROCESSORS",
		"PROCESSOR_ARCHITECTURE",
		// ytimesy's own switches for the local runner.
		"YTIMESY_FORCE_TMUX_SHIM",
		"YTIMESY_TMUX_RELAY",
		"YTIMESY_TMUX_PY",
		"YTIMESY_TMUX_DIR",
		"YTIMESY_STATE_DIR",
		"YTIMESY_BASH",
	].map((name) => name.toUpperCase()),
);

/** Families of names: git's own settings, locale, XDG folders, package-manager settings, Homebrew. */
const PREFIXES = [
	"GIT_",
	"LC_",
	"XDG_",
	"NPM_CONFIG_",
	"npm_config_",
	"HOMEBREW_",
	"ASDF_",
	"MISE_",
	"COREPACK_",
	"PIP_",
	"UV_",
];

/** Case-insensitive on Windows, where `Path` and `PATH` are the same variable. */
export function localAgentEnv(
	env: Readonly<Record<string, string | undefined>>,
	platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
	const result: NodeJS.ProcessEnv = {};
	for (const [name, value] of Object.entries(env)) {
		if (value === undefined) continue;
		const key = name.toUpperCase();
		// POSIX names are case-sensitive, but proxies are conventionally both.
		const known =
			EXACT.has(key) &&
			(platform === "win32" || name === key || isProxyOrCertificate(key));
		const family = PREFIXES.some((prefix) =>
			platform === "win32" ? key.startsWith(prefix) : name.startsWith(prefix),
		);
		if (known || family) result[name] = value;
	}
	return result;
}

function isProxyOrCertificate(key: string) {
	return key.endsWith("_PROXY");
}
