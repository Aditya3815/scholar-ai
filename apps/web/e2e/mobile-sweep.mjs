// Browser e2e: every page of the rail, on a phone (320, 360 and 390 px) and in each theme: nothing is wider than the screen, nothing that can be pressed is smaller than 24 by 24 px
// (WCAG 2.2, 2.5.8), and axe finds no violation. Same setup as e2e/library.mjs (Worker on :8788 with a fake identity provider, `npm run build` done). Run:  node e2e/mobile-sweep.mjs [baseUrl]
import { BASE, axeCheck, countFailure, finish, launch, noSideways, ok, phone, setTheme, startIdp, watchPage } from "./lib/browser.mjs";

const idp = await startIdp();
idp.setUser({ sub: "sweep-1", email: "sweep@example.edu", email_verified: true, name: "Sweep Tester" });
const PAGES = ["/", "/papers", "/library", "/verify", "/idea", "/literature-scan", "/settings", "/privacy", "/terms"];
const THEMES = ["light", "dark", "read"];
const WIDTHS = [320, 360, 390];

/** What sticks out of the screen on the right, and what is too small to press (visible controls only). */
const audit = (p) =>
  p.evaluate(() => {
    const W = document.documentElement.clientWidth;
    const shown = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && !e.closest("[hidden],[aria-hidden='true'],.sr-only"); };
    const clipped = (e) => { for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) { const o = getComputedStyle(n).overflowX; if (o === "auto" || o === "scroll" || o === "hidden") { const r = n.getBoundingClientRect(); if (r.right <= W + 1) return true; } } return false; };
    const wide = [...document.querySelectorAll("body *")].filter((e) => shown(e) && e.getBoundingClientRect().right > W + 1 && !clipped(e) && getComputedStyle(e).position !== "fixed").slice(0, 4).map((e) => e.tagName.toLowerCase() + "." + String(e.className).slice(0, 40) + " " + Math.round(e.getBoundingClientRect().right));
    const small = [...document.querySelectorAll("button, a[href], [role=button], input:not([type=hidden]), select, textarea")].filter((e) => shown(e) && !e.matches("a.skip, .skip-link") && (() => { const r = e.getBoundingClientRect(); return r.width < 24 || r.height < 24; })() && !(e.tagName === "A" && e.closest("p, li, span.text, .legal") && getComputedStyle(e).display === "inline")).slice(0, 4).map((e) => (e.getAttribute("aria-label") || e.textContent || e.tagName).trim().slice(0, 30) + " " + Math.round(e.getBoundingClientRect().width) + "x" + Math.round(e.getBoundingClientRect().height));
    return { wide, small };
  });

const browser = await launch();
const errors = [];
try {
  for (const w of WIDTHS) {
    const ctx = await browser.newContext(phone(w, 780));
    const page = await ctx.newPage();
    watchPage(page, errors);
    await page.goto(BASE + "/", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /^Sign in$/ }).first().click();
    await page.getByRole("button", { name: "Continue with Google" }).last().click();
    await page.locator("#hm-h").waitFor({ timeout: 20000 });
    console.log(`${w} px`);
    for (const path of PAGES) {
      await page.goto(BASE + path, { waitUntil: "networkidle" });
      await page.waitForTimeout(500);
      for (const theme of THEMES) {
        await setTheme(page, theme, 250);
        const a = await audit(page);
        ok((await noSideways(page)) && a.wide.length === 0, `${w} ${path} ${theme}: nothing is wider than the screen${a.wide.length ? " (" + a.wide.join("; ") + ")" : ""}`);
        ok(a.small.length === 0, `${w} ${path} ${theme}: every control is at least 24 by 24 px${a.small.length ? " (" + a.small.join("; ") + ")" : ""}`);
      }
      if (w === 360) for (const theme of THEMES) { await setTheme(page, theme, 250); await axeCheck(page, `${path} on a phone, ${theme}`, { said: true }); }
    }
    await ctx.close();
  }
} catch (e) {
  countFailure();
  console.log(` FAIL unexpected: ${e.stack?.split("\n").slice(0, 4).join(" | ")}`);
} finally {
  ok(errors.length === 0, `no page error and no console error (${errors.length ? errors[0].slice(0, 160) : "none"})`);
  await browser.close();
  idp.close();
}
finish("all checks passed", (n) => `${n} check(s) FAILED`);
