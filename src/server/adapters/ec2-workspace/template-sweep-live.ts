import { sweepEc2Templates } from "#/server/services/ec2-template-sweep";
import { database } from "../database";
import { ec2PlacementContext } from "./placement-live";

/**
 * The scheduled template sweep (executor cron, "template-gc"): removes the
 * template images no project's workspace records as current and that are past
 * the grace period. Does nothing when this deployment has no EC2 hosts.
 */
export async function sweepEc2TemplatesLive(env = process.env) {
	const context = ec2PlacementContext(env);
	if (!context) return { removed: [] as string[] };
	const { ec2 } = context;
	return sweepEc2Templates({
		held: async () =>
			(await ec2.health()).flatMap((host) => host.health?.templates ?? []),
		current: async () => {
			const result = await database().query<{ ec2_template: string }>(
				`/* ec2TemplatesCurrent */ select ec2_template from workspace where ec2_template is not null`,
			);
			return new Set(result.rows.map((row) => row.ec2_template));
		},
		remove: (name) => ec2.removeTemplate(name),
	});
}
