/** Where the app talks to. A development run points it elsewhere through the environment. */
export const BASE_URL = (
	process.env.EXPO_PUBLIC_YTIMESY_URL ?? "https://ytimesy.com"
).replace(/\/$/, "");

/** `name=value`: a session handed in by a development run, never stored. */
export const DEV_SESSION = __DEV__
	? process.env.EXPO_PUBLIC_YTIMESY_SESSION || null
	: null;

export const APP_VERSION = "0.1.0";

/** The Android build, which an update must be above; 0 anywhere else. */
export const APP_BUILD = Number(process.env.EXPO_PUBLIC_YTIMESY_BUILD) || 0;

/** The journeys' build has a made-up push token: an emulator has no real one. */
export const PUSH_TOKEN = process.env.EXPO_PUBLIC_YTIMESY_PUSH_TOKEN || null;

/**
 * The training policy (src/content/legal/versions.ts) that the app's own words
 * about "Help improve ytimesy" describe. A test fails when the policy moves on:
 * read those words again, then change this.
 */
export const TRAINING_POLICY_SHOWN = "2026-11-02";
