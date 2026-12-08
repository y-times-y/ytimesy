/**
 * "Launch at login": the app starts with the computer, hidden (`--hidden`:
 * only the tray or menu bar icon), so local chats are ready without opening
 * a window. macOS and Windows have Electron's login items; Linux has the
 * XDG autostart folder (~/.config/autostart), which every desktop reads.
 */
import fs from "node:fs";
import path from "node:path";

export const HIDDEN_ARGUMENT = "--hidden";

/** The autostart entry for Linux: the AppImage's own path when run from one. */
export function linuxAutostartEntry(executable: string) {
	const quoted = `"${executable.replace(/(["\\$`])/g, "\\$1")}"`;
	return [
		"[Desktop Entry]",
		"Type=Application",
		"Name=ytimesy",
		"Comment=ytimesy, ready for local chats",
		`Exec=${quoted} ${HIDDEN_ARGUMENT}`,
		"Terminal=false",
		"X-GNOME-Autostart-enabled=true",
		"",
	].join("\n");
}

export function linuxAutostartFile(env: NodeJS.ProcessEnv, home: string) {
	const config = env.XDG_CONFIG_HOME || path.join(home, ".config");
	return path.join(config, "autostart", "ytimesy.desktop");
}

/** What the platform needs to start the app at login, or stop doing so. */
export function setLaunchAtLogin(input: {
	readonly enabled: boolean;
	readonly platform: NodeJS.Platform;
	readonly env: NodeJS.ProcessEnv;
	readonly home: string;
	readonly execPath: string;
	/** Electron's app.setLoginItemSettings (macOS, Windows). */
	readonly setLoginItemSettings: (settings: {
		openAtLogin: boolean;
		args?: string[];
	}) => void;
}) {
	if (input.platform === "linux") {
		const file = linuxAutostartFile(input.env, input.home);
		if (!input.enabled) {
			fs.rmSync(file, { force: true });
			return;
		}
		fs.mkdirSync(path.dirname(file), { recursive: true });
		// An AppImage runs from a temporary mount: start the image itself.
		fs.writeFileSync(
			file,
			linuxAutostartEntry(input.env.APPIMAGE || input.execPath),
		);
		return;
	}
	// Windows passes the arguments; macOS says so with wasOpenedAtLogin.
	input.setLoginItemSettings({
		openAtLogin: input.enabled,
		args: [HIDDEN_ARGUMENT],
	});
}

/** This start came from the login item: no window until asked for. */
export function startedHidden(
	argv: readonly string[],
	macOpenedAtLogin: boolean,
) {
	return argv.includes(HIDDEN_ARGUMENT) || macOpenedAtLogin;
}
