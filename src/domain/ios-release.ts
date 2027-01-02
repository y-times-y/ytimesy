/**
 * The public TestFlight link of the "Early access" group, the second step at
 * ytimesy.com/download/ios. Becomes the App Store page once the app is there,
 * and then that page can go straight to it.
 */
export const IOS_APP_URL = "https://testflight.apple.com/join/kGYJeyv7";

/** Apple's app that installs ytimesy until it is in the App Store. */
export const TESTFLIGHT_URL =
	"https://apps.apple.com/app/testflight/id899247664";

/**
 * The native part of the iPhone app people have on TestFlight (Build 3). An
 * update sent by itself only reaches apps with this one: mobile-update.yml
 * compares it. Change it with each new iPhone app: the build's `fingerprint`
 * file, in EXUpdates.bundle.
 */
export const IOS_RUNTIME = "cdb351cf1c6dc239e35b33d6cac1b13391935db3";
