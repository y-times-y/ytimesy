/** What an AppImage's launcher sets for the app itself. */
const LAUNCHER_ONLY = ["APPDIR", "ARGV0", "OWD"];
/** Lists of folders the launcher puts its own in front of. */
const FOLDER_LISTS = [
	"PATH",
	"LD_LIBRARY_PATH",
	"XDG_DATA_DIRS",
	"GSETTINGS_SCHEMA_DIR",
];

/**
 * An AppImage runs from a folder mounted for as long as the app is open, and
 * its launcher points PATH and LD_LIBRARY_PATH there. A program the app starts
 * (the terminal's shell, git, an agent) would load the app's libraries instead
 * of the system's, so they are taken out of `env` before anything is started.
 * APPIMAGE stays: the updater and the login item need it.
 */
export function forgetAppImageMount(env: NodeJS.ProcessEnv = process.env) {
	const mount = env.APPDIR?.replace(/\/+$/, "");
	if (!mount) return;
	const inMount = (folder: string) =>
		folder === mount || folder.startsWith(`${mount}/`);
	for (const name of FOLDER_LISTS) {
		const kept = env[name]
			?.split(":")
			.filter((folder) => folder && !inMount(folder));
		if (kept?.length) env[name] = kept.join(":");
		else delete env[name];
	}
	for (const name of LAUNCHER_ONLY) delete env[name];
}
