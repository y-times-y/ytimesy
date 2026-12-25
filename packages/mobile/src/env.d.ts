// The variables shared `#/domain` modules read when they run on the server.
// They are never set on a phone.
declare namespace NodeJS {
	interface ProcessEnv {
		readonly YTIMESY_ENVIRONMENT?: string;
		readonly APP_URL?: string;
		readonly YTIMESY_XAI_SUBSCRIPTION_ENABLED?: string;
	}
}
