/** Where the app talks to. A development run points it elsewhere through the environment. */
export const BASE_URL = (
	process.env.EXPO_PUBLIC_YTIMESY_URL ?? "https://ytimesy.com"
).replace(/\/$/, "");

/** `name=value`: a session handed in by a development run, never stored. */
export const DEV_SESSION = __DEV__
	? process.env.EXPO_PUBLIC_YTIMESY_SESSION || null
	: null;

export const APP_VERSION = "0.1.0";
