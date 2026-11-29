import * as ec2 from "@distilled.cloud/aws/ec2";
import * as Effect from "effect/Effect";

/**
 * The default VPC's default-for-AZ subnets, as fleet.py used: read at plan
 * time, so no account identifier is kept in the repository.
 */
export const defaultSubnetIds = Effect.gen(function* () {
	const { Vpcs } = yield* ec2.describeVpcs({ Filters: [{ Name: "isDefault", Values: ["true"] }] });
	const vpcId = Vpcs?.[0]?.VpcId;
	if (!vpcId) return yield* Effect.die(new Error("The region has no default VPC."));
	const { Subnets } = yield* ec2.describeSubnets({
		Filters: [
			{ Name: "vpc-id", Values: [vpcId] },
			{ Name: "default-for-az", Values: ["true"] },
		],
	});
	const ids = (Subnets ?? [])
		.map((subnet) => subnet.SubnetId)
		.filter((id): id is `subnet-${string}` => id?.startsWith("subnet-") ?? false)
		.sort();
	if (ids.length === 0) return yield* Effect.die(new Error("The default VPC has no default subnets."));
	return ids;
}).pipe(Effect.orDie);
