// Merges a duplicate paired computer into the one you keep (one-time repair;
// see src/server/adapters/local-device-merge.ts). A DRY RUN unless --apply.
//
//   List an account's computers that look the same:
//     node --env-file=.env --import tsx scripts/merge-duplicate-computers.ts --user <userId>
//   Show what merging would do (changes nothing):
//     ... --user <userId> --keep <deviceId> --retire <deviceId>
//   Do it:
//     ... --user <userId> --keep <deviceId> --retire <deviceId> --apply
//
// Nothing is deleted: the old computer is marked removed, its chats move to the
// kept computer, and an empty duplicate Super agent is archived. Two Super
// agents that both hold history stop it (nothing changes). Run it against the
// development database only unless the owner says otherwise; it refuses a
// database whose user name holds YTIMESY_PRODUCTION_DATABASE_REF.
import { parseArgs } from "node:util";
import {
	findDuplicateComputers,
	mergeComputers,
} from "../src/server/adapters/local-device-merge";

const productionRef = process.env.YTIMESY_PRODUCTION_DATABASE_REF ?? "";
if (!productionRef)
	throw new Error(
		"Set YTIMESY_PRODUCTION_DATABASE_REF so this can refuse the production database.",
	);
const databaseUser = new URL(process.env.DATABASE_URL ?? "").username;
if (!databaseUser || databaseUser.includes(productionRef))
	throw new Error("This runs on the development database only.");

const { values } = parseArgs({
	options: {
		user: { type: "string" },
		keep: { type: "string" },
		retire: { type: "string" },
		apply: { type: "boolean", default: false },
	},
});
if (!values.user) throw new Error("Give --user <userId>.");

if (!values.keep || !values.retire) {
	console.log(
		JSON.stringify(await findDuplicateComputers(values.user), null, 2),
	);
} else {
	const plan = await mergeComputers(values.user, {
		keepDeviceId: values.keep,
		retireDeviceId: values.retire,
		dryRun: !values.apply,
	});
	console.log(JSON.stringify(plan, null, 2));
	if (!values.apply)
		console.log("Dry run: nothing changed. Add --apply to do it.");
	else if (!plan.applied)
		console.log("Not applied: see the conflicts above; nothing changed.");
}
process.exit(0);
