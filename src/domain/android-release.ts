/**
 * The Android app people download: a file signed with the permanent key, on a
 * GitHub release of its own. Its build number is the Android workflow's run
 * number. To release: run that workflow with `phone`, put the file on the
 * release named here, then change this number. Installed apps read it from
 * /api/version and offer the update.
 */
export const ANDROID_BUILD = 154;

export const androidApkUrl = (build: number) =>
	`https://github.com/y-times-y/ytimesy/releases/download/android-${build}/ytimesy-android.apk`;
