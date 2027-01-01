import { ANDROID_BUILD } from "#/domain/android-release";
import { CLAUDE_CODE_NEEDS } from "#/domain/cli-model-requirements";
import { desktopVersionPolicy } from "#/domain/desktop-version";

/**
 * What /api/version answers: the build this Worker runs (open tabs and the
 * deploy's smoke check read `build`) and the desktop app's version policy
 * (docs/desktop-versioning.md): the oldest app version still supported and
 * the latest version of each channel, and the newest Android app. Every policy field is null when unset,
 * and an app treats a missing or unreadable answer as "no minimum".
 * `claudeCodeNeeds` is the Claude Code version each listed model needs, for an
 * app released before the model was (docs/local-execution.md).
 */
export function versionBody(
	build: string,
	env: Readonly<Record<string, string | undefined>>,
) {
	return {
		build,
		androidBuild: ANDROID_BUILD,
		...desktopVersionPolicy(env),
		claudeCodeNeeds: CLAUDE_CODE_NEEDS,
	};
}
