// Citation Audit page. The audit's routes are stubbed so the verdicts are fixed (the routes themselves are covered by the API's tests); what is checked here is what the person sees and what the page sends.
//   node e2e/audit.mjs [baseUrl]       (default: the integration Worker)
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BASE, axeCheck, countFailure, finish, launch, ok } from "./lib/browser.mjs";

const OUT = fileURLToPath(new URL("./shots/", import.meta.url));
mkdirSync(OUT, { recursive: true });

const PARAGRAPH = "Method A improves accuracy [1]. Method B always beats Method A [2]. Both methods reduce cost [1, 3]. Another claim holds [4]. A last claim is made [5].";
const REFERENCES = [
  "[1] Alpha, A. (2020). A paper about method A. Journal of Things, 1, 1-9.",
  "[2] Beta, B. (2020). A paper about method B. Journal of Things, 2, 1-9.",
  "[3] Gamma, G. (2020). A paper about costs. Journal of Things, 3, 1-9.",
  "[4] Delta, D. (2020). A paper with only an abstract. Journal of Things, 4, 1-9.",
  "[5] Epsilon, E. (2020). A paper that was later retracted. Journal of Things, 5, 1-9.",
].join("\n");
const NAMES = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"];
const nameOf = (ref) => NAMES.find((n) => ref.includes(n));
const doiOf = (ref) => `10.1000/${nameOf(ref).toLowerCase()}`;

const base = (ref, over) => ({
  verdict: "nahi_mila", reason: null, evidence: "full_text", extractionComplete: true, semanticUsed: true, sentences: [], diff: null, n: 8, scored: 120, license: "CC-BY-4.0", retracted: false,
  judgeVersion: "aj-e2e", trace: "e2e", paper: { doi: doiOf(ref), textVersion: "h1" }, fullTextAbsentAllowed: false, ...over,
});
const VERDICT_OF = {
  Alpha: (r) => base(r, { verdict: "support", sentences: [{ idx: 4, text: "Method A improved accuracy by a clear margin." }] }),
  Beta: (r) => base(r, { verdict: "overstated", sentences: [{ idx: 9, text: "B was associated with higher scores." }], diff: { paper: "association", draft: "always beats" } }),
  Gamma: (r) => base(r, { n: 8 }),
  Delta: (r) => base(r, { evidence: "abstract", license: null, n: 1 }),
  Epsilon: (r) => base(r, { verdict: "support", retracted: true, sentences: [{ idx: 2, text: "The effect was observed." }] }),
};

/** Stubs the signed-in user and the audit routes; `calls` records what the page sent. */
const SHARES = new Map();
let shareSeq = 0;
async function stubShared(page, calls) {
  await page.route("**/api/v1/audit/shared/*", (route) => {
    const token = new URL(route.request().url()).pathname.split("/").pop();
    calls.push({ path: "/shared", cookie: route.request().headers().cookie ?? null });
    const r = SHARES.get(token);
    return r ? route.fulfill({ json: { report: r, expiresAt: new Date(Date.now() + 30 * 864e5).toISOString() } }) : route.fulfill({ status: 404, json: { type: "not_found", title: "This link does not work", status: 404 } });
  });
}
async function stub(page, { status, calls }) {
  await stubShared(page, calls);
  await page.route("**/api/v1/audit/share", (route) => {
    const body = route.request().postDataJSON();
    calls.push({ path: "/share", body });
    const token = ("t" + ++shareSeq).padEnd(43, "x");
    SHARES.set(token, { v: 1, createdAt: new Date().toISOString(), judgeVersion: body.judgeVersion, claims: body.claims.map((c) => ({ ...c, verdicts: c.verdicts.map((v) => ({ ...v, license: v.license ?? "cc-by", sentences: v.sentences.slice(0, 2) })) })) });
    return route.fulfill({ status: 201, json: { id: "a".repeat(24), token, expiresAt: new Date(Date.now() + 30 * 864e5).toISOString() } });
  });
  await page.route("**/api/v1/audit/share/*", (route) => {
    calls.push({ path: "/share-delete" });
    for (const k of [...SHARES.keys()]) SHARES.delete(k);
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { user: { id: "u1", name: "Priya", email: null, orcid: null, avatarUrl: null, role: "scholar", providers: ["google"], privacyAck: "x" } } }));
  await page.route("**/api/v1/audit/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1/audit", "");
    // the share routes have handlers of their own, registered before this one
    if (path === "/share" || path.startsWith("/share/") || path.startsWith("/shared/")) return route.fallback();
    const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
    calls.push({ path, body });
    if (path === "/status") return status ? route.fulfill({ json: status }) : route.fulfill({ status: 404, json: { type: "not_found", title: "Not found", status: 404 } });
    if (path === "/claims") {
      const spans = [...body.paragraph.matchAll(/[^.]+\./g)].map((m) => ({ start: m.index + (m[0].length - m[0].trimStart().length), end: m.index + m[0].length, markerIdx: [] }));
      for (const s of spans) s.markerIdx = body.markers.flatMap((mk, i) => (mk.start >= s.start && mk.end <= s.end ? [i] : []));
      return route.fulfill({ json: { claims: spans.filter((s) => s.markerIdx.length) } });
    }
    if (path === "/paper") return route.fulfill({ json: { doi: doiOf(body.reference), textVersion: "h1" } });
    if (path === "/check") {
      const n = nameOf(body.reference);
      await new Promise((r) => setTimeout(r, 120));
      if (n === "Epsilon" && !calls.some((c) => c.path === "/check" && nameOf(c.body.reference) === "Epsilon" && c !== calls.at(-1))) return route.fulfill({ json: { pending: true, retryAfterMs: 1000 } });
      return route.fulfill({ json: VERDICT_OF[n](body.reference) });
    }
    if (path === "/combine") return route.fulfill({ json: { line: "together_support" } });
    if (path === "/flag") return route.fulfill({ json: { ok: true } });
    return route.fulfill({ status: 404, json: {} });
  });
}
const STATUS = { on: true, cap: 5, daily: 30, judgeVersion: "aj-e2e", gateOpen: true, fullTextAbsentAllowed: false };

const browser = await launch();
const errors = [];
const watch = (p) => {
  p.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource.*(401|403|404)/.test(m.text())) errors.push("console: " + m.text()); });
};

try {
  /* ---------- off: nothing of it is shown ---------- */
  console.log("off");
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    watch(page);
    await stub(page, { status: null, calls: [] });
    await page.goto(BASE + "/home", { waitUntil: "networkidle" });
    ok((await page.locator(".ws-rail").getByRole("link", { name: "Citation Audit" }).count()) === 0, "the rail has no Citation Audit link when the audit is off for this account");
    await page.goto(BASE + "/citation-audit", { waitUntil: "networkidle" });
    ok(await page.getByText("abhi aapke account ke liye chalu nahi hai").isVisible(), "the page says so, in a line, when it is opened by its address");
    ok(await page.getByRole("button", { name: "Jaanch shuru karo" }).isDisabled(), "and the run button stays off");
    await ctx.close();
  }

  /* ---------- gate shut ---------- */
  console.log("gate");
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    watch(page);
    await stub(page, { status: { ...STATUS, gateOpen: false }, calls: [] });
    await page.goto(BASE + "/citation-audit", { waitUntil: "networkidle" });
    await page.getByText("Citation Audit abhi band hai").waitFor();
    await page.getByLabel("Aapka paragraph").fill(PARAGRAPH);
    await page.getByLabel("Reference list").fill(REFERENCES);
    ok(await page.getByRole("button", { name: "Jaanch shuru karo" }).isDisabled(), "with the accuracy gate shut the run button is off, whatever is pasted");
    await ctx.close();
  }

  /* ---------- on ---------- */
  console.log("a run");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  watch(page);
  const calls = [];
  await stub(page, { status: STATUS, calls });
  await page.goto(BASE + "/home", { waitUntil: "networkidle" });
  const rail = page.locator(".ws-rail");
  await rail.getByRole("link", { name: "Citation Audit", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: /Kya yeh paper/ }).waitFor();
  ok(new URL(page.url()).pathname === "/citation-audit", "the rail opens /citation-audit without a reload");
  ok((await page.title()).startsWith("Citation Audit"), "the title follows the page");
  await page.screenshot({ path: OUT + "60-audit-idle.png" });
  await axeCheck(page, "audit idle", { said: true });

  await page.getByLabel("Aapka paragraph").fill(PARAGRAPH);
  await page.getByLabel("Reference list").fill(REFERENCES);
  await page.getByRole("button", { name: "Jaanch shuru karo" }).click();
  await page.locator(".audit-claim").nth(4).waitFor();
  await page.waitForFunction(() => !document.querySelector(".audit-progress"), null, { timeout: 20000 });

  const text = async () => (await page.locator(".audit-results").innerText()).replace(/\s+/g, " ");
  const t1 = await text();
  ok(/Support karta hai/.test(t1) && /Aapne paper se zyaada kaha hai/.test(t1), "support and overstated verdicts are shown");
  ok(/Paper kehta hai\s+association/i.test(t1) && /Aapne likha\s+always beats/i.test(t1), "an overstated verdict shows what the paper says and what the draft says");
  ok(/Dekhe gaye 8 passages mein nahi mili \(paper ke poore text mein se chune gaye\)/.test(t1), "'not found' says how many passages were seen, in the spec's words");
  ok(/Abstract mein nahi mili \(poora paper nahi padha gaya\)/.test(t1), "and, when only the abstract was read, says so");
  ok(!/Paper ke poore text mein yeh baat nahi mili/.test(t1), "the 'not in the whole paper' wording is never drawn while the server does not allow it");
  ok(/Poora text padha gaya/.test(t1) && /Sirf abstract padha gaya/.test(t1), "each verdict says what was read");
  ok(/License: CC-BY-4.0/.test(t1) && /License: publisher licence \/ pata nahi/.test(t1), "each verdict shows the paper's license");
  ok(/Yeh papers milkar bhi poora support nahi karte/.test(t1), "a claim citing a paper that found nothing is 'not fully supported together'");
  ok(calls.filter((c) => c.path === "/combine").length === 0, "and that was decided without asking a model");
  ok(/Ek audit mein 5 citations tak/.test(await page.locator("body").innerText()), "the cap is explained when a citation waits past it");
  const checksAfterRun = calls.filter((c) => c.path === "/check").length;
  ok(checksAfterRun === 5, `five citations were checked, the sixth waits (${checksAfterRun})`);
  ok(calls.filter((c) => c.path === "/check").every((c) => Object.keys(c.body).sort().join() === "claim,reference"), "a check sends the claim and the reference and nothing else");
  ok(calls.filter((c) => c.path === "/check").some((c) => c.body.claim === "Method A improves accuracy [1]."), "the claim is the sentence exactly as written");
  await page.screenshot({ path: OUT + "61-audit-results.png", fullPage: true });
  await axeCheck(page, "audit results", { said: true });

  /* ---------- a citation past the cap ---------- */
  console.log("over the cap");
  await page.getByRole("button", { name: "Check karo" }).click();
  await page.getByText("Support karta hai, lekin yeh paper retracted hai").waitFor({ timeout: 20000 });
  ok(await page.locator('.audit-verdict[data-tone="bad"]', { hasText: "retracted hai" }).isVisible(), "a retracted paper is never a plain 'support': the red retracted wording is shown");
  const eps = calls.filter((c) => c.path === "/check" && /Epsilon/.test(c.body.reference)).length;
  ok(eps === 2, `the paper still being read was asked about again, and only then answered (${eps} asks)`);

  /* ---------- the flag ---------- */
  console.log("flag");
  await page.getByRole("button", { name: "Yeh verdict galat hai" }).first().click();
  await page.getByRole("button", { name: "Bhejo" }).click();
  await page.getByText("Dhanyavaad").waitFor();
  const flag1 = calls.filter((c) => c.path === "/flag")[0].body;
  ok(!("text" in flag1), "the default report has no text of the draft");
  ok(Object.keys(flag1).sort().join() === "category,doi,evidence,judgeVersion,sentenceIdx,verdict,verdictId", `and carries only the verdict's own facts (${Object.keys(flag1).sort().join()})`);
  ok(!JSON.stringify(flag1).includes("Method A"), "no word of the sentence is in it");
  await page.getByRole("button", { name: "Yeh verdict galat hai" }).first().click();
  await page.getByLabel(/Mera sentence aur neeche ka note/).check();
  await page.getByLabel("Note (optional)").fill("page 4 says otherwise");
  await page.getByRole("button", { name: "Bhejo" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".audit-flag-done").length === 2);
  const flag2 = calls.filter((c) => c.path === "/flag")[1].body;
  ok(flag2.text?.claim === "Method B always beats Method A [2]." && flag2.text?.note === "page 4 says otherwise", "the sentence and the note go only when their own box is ticked");

  /* ---------- the browser's memory ---------- */
  console.log("cache");
  const before = calls.filter((c) => c.path === "/check").length;
  await page.getByRole("button", { name: "Jaanch shuru karo" }).click();
  await page.waitForFunction(() => !document.querySelector(".audit-progress"), null, { timeout: 20000 });
  await page.waitForTimeout(300);
  const after = calls.filter((c) => c.path === "/check").length;
  ok(after === before, `a second run asks no model for verdicts already found (${after - before} new checks)`);
  ok(/browser se/.test(await text()), "and says the verdicts came from the browser");

  /* ---------- sharing ---------- */
  console.log("share");
  ok(!calls.some((c) => c.path === "/share"), "nothing was shared by running the audit");
  // the second run left the sixth citation waiting again; checked once more, it is part of what is shared
  await page.getByRole("button", { name: "Check karo" }).click();
  await page.getByText("Support karta hai, lekin yeh paper retracted hai").waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: "Report share karein" }).click();
  await page.getByText("Is report mein aapka draft text hai. Link wala koi bhi ise padh sakta hai.").waitFor();
  ok(!calls.some((c) => c.path === "/share"), "the line about the draft text comes first, and nothing is sent until the second button");
  await axeCheck(page, "audit share box", { said: true });
  await page.getByRole("button", { name: "Link banao" }).click();
  const linkBox = page.getByLabel("Report ka link");
  await linkBox.waitFor();
  const link = await linkBox.inputValue();
  ok(/\/s\/a\/[A-Za-z0-9_-]{43}$/.test(link), `the link is /s/a/<token> (${link.slice(-50)})`);
  const sharedBody = calls.find((c) => c.path === "/share").body;
  ok(Object.keys(sharedBody).sort().join() === "claims,judgeVersion", "the request is the claims and the judge version only");
  ok(sharedBody.claims.length === 5 && sharedBody.claims.some((c) => c.text === "Method A improves accuracy [1]."), `five claims go, as written (${sharedBody.claims.length})`);
  const token = link.split("/").pop();

  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const sp = await ctx2.newPage();
  watch(sp);
  const sharedCalls = [];
  await stubShared(sp, sharedCalls);
  await sp.goto(link.replace(/^https?:\/\/[^/]+/, BASE), { waitUntil: "networkidle" });
  await sp.getByRole("heading", { level: 1, name: /Kya yeh papers sach mein/ }).waitFor();
  const st = (await sp.locator(".audit").innerText()).replace(/\s+/g, " ");
  ok(/Method B always beats Method A \[2\]\./.test(st) && /Aapne paper se zyaada kaha hai/.test(st), "a person with the link, signed out, reads the claims and verdicts");
  ok(/Support karta hai, lekin yeh paper retracted hai/.test(st), "and the retracted wording");
  ok((await sp.getByRole("button", { name: "Yeh verdict galat hai" }).count()) === 0, "a shared report has no flag button");
  const doiLink = sp.getByRole("link", { name: "Paper kholiye (DOI)" }).first();
  ok(/^https:\/\/doi\.org\/10\.1000\//.test((await doiLink.getAttribute("href")) ?? "") && /noreferrer/.test((await doiLink.getAttribute("rel")) ?? ""), "each paper links to its DOI, without a referrer");
  ok(sharedCalls.every((c) => c.cookie === null), "the read sends no cookie");
  await sp.screenshot({ path: OUT + "63-audit-shared.png", fullPage: true });
  await axeCheck(sp, "audit shared report", { said: true });
  const real = await fetch(BASE + "/s/a/" + token);
  ok(real.status === 200 && real.headers.get("x-robots-tag") === "noindex, nofollow", `the page itself is not indexed (${real.headers.get("x-robots-tag")})`);
  ok(real.headers.get("cache-control") === "no-store", `and not kept (${real.headers.get("cache-control")})`);
  ok((real.headers.get("referrer-policy") ?? "").split(",").map((x) => x.trim()).at(-1) === "no-referrer", `and sends no referrer (${real.headers.get("referrer-policy")})`);
  ok((real.headers.get("content-security-policy") ?? "").includes("frame-ancestors 'none'"), "and cannot be framed");

  await page.getByRole("button", { name: "Link band karo" }).click();
  await page.getByText("Link band ho gaya").waitFor();
  await sp.reload({ waitUntil: "networkidle" });
  await sp.getByText("Yeh link kaam nahi karta").waitFor();
  ok(true, "once the person ends the link, it opens nothing");
  await ctx2.close();

  /* ---------- phone ---------- */
  console.log("phone");
  const p2 = await browser.newPage({ viewport: { width: 375, height: 800 } });
  watch(p2);
  await stub(p2, { status: STATUS, calls: [] });
  await p2.goto(BASE + "/citation-audit", { waitUntil: "networkidle" });
  await p2.getByLabel("Aapka paragraph").fill(PARAGRAPH);
  await p2.getByLabel("Reference list").fill(REFERENCES);
  await p2.getByRole("button", { name: "Jaanch shuru karo" }).click();
  await p2.waitForFunction(() => document.querySelectorAll(".audit-card").length >= 5 && !document.querySelector(".audit-progress"), null, { timeout: 20000 });
  ok(await p2.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), "375px: nothing scrolls sideways");
  await p2.screenshot({ path: OUT + "62-audit-375.png", fullPage: true });
  await axeCheck(p2, "audit results, 375px", { said: true });
  await p2.close();

  ok(errors.length === 0, `no console/page errors${errors.length ? ": " + errors.join(" | ").slice(0, 400) : ""}`);
} catch (e) {
  console.log(" FAIL unexpected error:", e);
  countFailure();
}
await browser.close();
finish("all citation audit browser checks passed", (n) => `${n} check(s) FAILED`);
