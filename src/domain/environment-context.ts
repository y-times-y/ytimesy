/** The builder's version: the setup report and how to treat baseline failures. */
export const BUILDER_ENVIRONMENT_INSTRUCTIONS =
	"The environment setup report (read_environment_report) lists the prepared revisions, setup steps and baseline check results; check it before changing code. A check that already failed in the baseline is an existing problem, not your regression: fix it only if it is part of the task, and never weaken checks to make them pass.";
