import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const file = require.resolve("react-dom/package.json").replace("package.json", "cjs/react-dom-client.production.js");
let text = readFileSync(file, "utf8");
const at = 'function throwOnHydrationMismatch(fiber) {\n  var error = Error(';
if (!text.includes(at)) throw new Error("React changed");
text = text.replace(at, `function throwOnHydrationMismatch(fiber) {
  try {
    var up = [];
    for (var f = fiber; f && up.length < 40; f = f.return) {
      var t = f.type, p = f.memoizedProps || f.pendingProps || {};
      up.push(typeof t === "string" ? t + (p.id ? "#" + p.id : "") + (typeof p.className === "string" ? "." + p.className : "") : (t && (t.displayName || t.name)) || "tag" + f.tag);
    }
    var n = nextHydratableInstance;
    setTimeout(function (m) { throw new Error(m); }, 0, "[mismatch] wanted " + up.join(" < ") + " || server has " + (n ? (n.outerHTML || n.nodeType + ":" + n.data || "").slice(0, 500) + " || in " + (n.parentNode && n.parentNode.outerHTML || "").slice(0, 900) : "nothing") + " || ready " + document.readyState);
  } catch (e) {}
  var error = Error(`);
writeFileSync(file, text);
