// Seeds brand-new accounts (no chats, Terms accepted) into a running onboarding-shots stack's throwaway
// database and prints one session cookie per account. Never touches any other database.
// STACK_AUTH_SECRET is the stack Worker's BETTER_AUTH_SECRET (its worker.env), so the cookies verify.
//   node --import tsx scripts/ademark/onboarding-shots/seed-users.ts <stack-out-dir> <name> [<name>...]
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { freshDatabase as _unused } from "../../rehearsal/db";
import { applyRehearsalEnvironment } from "../../rehearsal/env";

void _unused;
const [outDir, ...names] = process.argv.slice(2) as string[];
if (!outDir || names.length === 0) throw new Error("<out-dir> <name>...");
const stack = JSON.parse(readFileSync(join(outDir, "stack.json"), "utf8")) as {
	databaseUrl: string;
};
if (!/onboarding_shots_\d+$/.test(stack.databaseUrl))
	throw new Error("Refusing: not an onboarding-shots throwaway database.");
applyRehearsalEnvironment(stack.databaseUrl);
const { seedOwner, createRehearsalUser } = await import("../../rehearsal/seed");
const { harnessVariantFromFlags } = await import(
	"../../../src/domain/harness-variant"
);
const { database } = await import("../../../src/server/adapters/database");
const { recordLegalAcceptance } = await import(
	"../../../src/server/adapters/legal-acceptance"
);
const owner = await seedOwner();
const result: Record<string, { userId: string; cookie: string }> = {};
for (const name of names) {
	const user = await createRehearsalUser(
		owner,
		name,
		harnessVariantFromFlags(),
	);
	await recordLegalAcceptance(user.userId, "signup");
	const token = randomBytes(24).toString("base64url");
	await database().query(
		`insert into auth_session(id,"expiresAt",token,"updatedAt","userId") values($1,now()+interval '1 day',$2,now(),$3)`,
		[randomUUID(), token, user.userId],
	);
	const signature = createHmac("sha256", process.env.STACK_AUTH_SECRET ?? "")
		.update(token)
		.digest("base64");
	result[name] = {
		userId: user.userId,
		cookie: encodeURIComponent(`${token}.${signature}`),
	};
}
console.log(JSON.stringify(result));
process.exit(0);
