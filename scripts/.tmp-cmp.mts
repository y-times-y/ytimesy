const m = await fetch("https://ytimesy.com/api/internal/test-session", { method: "POST", headers: { authorization: `Bearer ${process.env.YTIMESY_TEST_SESSION_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ action: "mint", caller: "cmp2" }) });
const body = (await m.json()) as { cookie?: { name: string; value: string }; error?: string };
if (!body.cookie) { console.log("mint refused:", body.error); process.exit(1); }
const { cookie } = body;
const { chromium } = await import("playwright-core");
const browser = await chromium.launch({ channel: "chrome", headless: true, args: process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(/\s+(?=--)/) : [] });
for (const base of ["https://ytimesy.com", "https://app-test.ytimesy.com"]) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addCookies([{ name: cookie.name, value: cookie.value, domain: new URL(base).hostname, path: "/", httpOnly: true, secure: true, sameSite: "Lax" }]);
  const page = await ctx.newPage();
  const seen: string[] = [];
  page.on("response", async (r) => { const u = new URL(r.url()); if (!u.pathname.startsWith("/_serverFn") && !u.pathname.startsWith("/api")) return; if (u.pathname.includes("rum") || u.pathname.includes("/api/github")) return; const t = (await r.text().catch(() => "")); const bad = /"error"|Error|unreachable|not configured|vault/i.test(t.slice(0, 4000)) && t.length < 4000; seen.push(`${r.status()} ${u.pathname.slice(0, 30)}${u.pathname.length > 30 ? ".." : ""} ${t.length}b${bad ? " ERRORISH:" + t.replace(/\s+/g, " ").slice(0, 110) : ""}`); });
  await page.goto(base);
  await page.waitForTimeout(8000);
  // Open the plan/usage surface if present.
  await page.getByText(/usage|plan/i).first().click({ timeout: 2000 }).catch(() => {});
  await page.waitForTimeout(4000);
  const errs = seen.filter((s) => s.includes("ERRORISH"));
  console.log(base, "| calls:", seen.length, "| error-looking answers:", errs.length);
  for (const e of errs.slice(0, 4)) console.log("   ", e);
  await ctx.close();
}
await browser.close();
