/** The directory holding every session's command root on a machine. */
export const COMMAND_ROOTS = "/tmp/ytimesy-api-commands";

/** What every session's directory of complete command output starts with. */
export const OUTPUT_DIRECTORY_PREFIX = "/tmp/ytimesy-output-";

/** Where files hold what a command wrote, which may stop in the middle. */
export const COMMAND_OUTPUT_PREFIXES = [
	`${COMMAND_ROOTS}/`,
	OUTPUT_DIRECTORY_PREFIX,
];
