// Exploration: send one message in a new chat on this computer, in the running app: tsx mk-chat.ts <port> <origin> "<text>"
import { attachPort } from "./drive";
import { chooseLocal, newChat, sendText, waitFor, COMPOSER } from "./drive";
const [port, origin, text] = process.argv.slice(2);

const c = await attachPort(Number(port), origin);
await waitFor(c, COMPOSER, 30000);
await newChat(c);
await chooseLocal(c);
console.log("sent:", await sendText(c, text as string));
c.close();
process.exit(0);
