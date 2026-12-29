import { z } from "zod";

const windowSchema = z.object({
	usedPercent: z.number().finite().min(0).max(100),
	windowDurationMins: z.number().positive().nullable().optional(),
	resetsAt: z.number().nonnegative().nullable().optional(),
});
const bucketSchema = z.object({
	limitId: z.string().optional().nullable(),
	limitName: z.string().optional().nullable(),
	primary: windowSchema.nullable().optional(),
	secondary: windowSchema.nullable().optional(),
});
const usageSchema = z.object({
	compacting: z.boolean().optional(),
	updatedAt: z.number().nullable().optional(),
	limits: z
		.object({
			rateLimits: bucketSchema.nullable().optional(),
			rateLimitsByLimitId: z
				.record(z.string(), bucketSchema)
				.nullable()
				.optional(),
		})
		.nullable()
		.optional(),
	context: z
		.object({
			last: z.object({ totalTokens: z.number().nonnegative() }),
			modelContextWindow: z.number().positive().nullable(),
			/** The total at which the agent compacts, when it is ours to know. */
			compactAtTokens: z.number().positive().optional(),
			/** The total shared out by an estimate of each part; the sum is the total. */
			parts: z
				.object({
					instructions: z.number().nonnegative(),
					messages: z.number().nonnegative(),
					work: z.number().nonnegative(),
				})
				.optional(),
		})
		.nullable()
		.optional(),
});
export type CodexUsage = z.infer<typeof usageSchema>;
