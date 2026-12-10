// Ask the stack's hub for a computer's state (signed like the web Worker): tsx hubstate.ts <stack.json> <deviceId> [notify|state]
import { readFileSync } from "node:fs";
import { signDeliveryRequest } from "../../../src/domain/delivery-auth";

const [file, deviceId, what = "state"] = process.argv.slice(2);
const s = JSON.parse(readFileSync(file as string, "utf8"));
const url = `${new URL(s.origin).origin.replace(":8871", ":8971")}/device-hub/v1/${what}`;
const body = JSON.stringify({
	deviceId,
	...(what === "notify" ? { why: "inbox" } : {}),
});
const r = await fetch(url, {
	method: "POST",
	headers: {
		...(await signDeliveryRequest(s.hubSecret, "POST", url, body)),
		"content-type": "application/json",
	},
	body,
});
console.log(r.status, await r.text());
