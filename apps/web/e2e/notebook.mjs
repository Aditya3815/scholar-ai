// Browser e2e for the Notebook of the new Paper Reader, phase 2 (docs/design/paper-reader.md, 19.9): written for READER "on" (the named run reader-on starts the Worker so;
// scripts/lib/suites.mjs). The Notes tab first; write and format (the toolbar, Ctrl+B, lists that continue); Markdown drawn as elements (a script tag stays text); Add to notes from the
// pop-up, from a Highlights card and by dragging, with In notes; p. N back to the paper; pages: add (named Page N), rename, style, move, delete and Undo; reorder by Ctrl+Shift+arrow, by drag and in All pages; a block moved by Alt+arrow and deleted with Undo;
// offline then back; two tabs on one page; a reload keeps everything; the phone's Paper view with the toast's Open; Markdown out; axe in Light, Dark and Read at 1280 and 390; no sideways scroll.
// Needs the Worker with the fake identity provider and the offline stand-ins: `npm run integration -w apps/api -- --browser --run=reader-on` starts it.
//   node e2e/notebook.mjs [baseUrl]    (default http://localhost:8788; READER must be on there)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
// With NB_SHOTS=<folder> it also takes the pictures of the page tabs (a tab dragged, All pages) for the owner.
if (process.env.NB_SHOTS) mkdirSync(process.env.NB_SHOTS, { recursive: true });
if (process.env.STYLE_SHOTS) mkdirSync(process.env.STYLE_SHOTS, { recursive: true });
import { SAMPLE_PAPER, makePdf } from "@scholar/test-support/make-pdf.mjs";
import { join } from "node:path";
import { BASE, REFUSED_OR_BUSY, axeCheck, countFailure, desk, finish, launch, noSideways, ok, phone, setTheme, sleep, startIdp, until, untilInPage, watchPage } from "./lib/browser.mjs";

// with AGENTS_SHOTS=<folder> it also takes the owner's pictures of underline and a resized picture (phase 3 fixes, 20 Nov 2026)
const SHOTS = process.env.AGENTS_SHOTS ?? null;
const shot = async (p, name) => {
  if (SHOTS) await p.screenshot({ path: join(SHOTS, `${name}.png`) });
};
const idp = await startIdp();
idp.setUser({ sub: "reader-notebook-1", email: "noor.n@example.edu", email_verified: true, name: "Noor N" });
const browser = await launch();
const errors = [];
// part 4 takes the browser offline on purpose: what the page tries then fails with ERR_INTERNET_DISCONNECTED, which is what it is meant to meet
const OFFLINE_OR_REFUSED = new RegExp(`${REFUSED_OR_BUSY.source}|net::ERR_INTERNET_DISCONNECTED`);
const watch = (p) => watchPage(p, errors, { allowed: OFFLINE_OR_REFUSED });
const axe = (p, label, context) => axeCheck(p, label, { inlineCites: true, context });

/** In the page: selects the idx-th longer piece of text on page 1 and lifts the "mouse" there. Returns the text. */
const pick = (p, idx = 1) =>
  p.evaluate(async (i) => {
    const layer = document.querySelector('[data-page="1"] .textLayer');
    // the text layer is filled after the canvas is painted: wait for the span asked for (a phone under load can be slow)
    const spans = () => [...layer.querySelectorAll("span")].filter((x) => x.children.length === 0 && (x.textContent ?? "").trim().length > 12);
    for (let t = 0; !spans()[i] && t < 100; t++) await new Promise((res) => setTimeout(res, 100));
    const sp = spans()[i];
    if (!sp) throw new Error(`page 1 has ${spans().length} longer pieces of text, and piece ${i} was asked for`);
    sp.scrollIntoView({ block: "center" });
    await new Promise((res) => setTimeout(res, 250));
    const r = document.createRange();
    r.selectNodeContents(sp);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    sp.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    return sp.textContent.trim();
  }, idx);

try {
  /* ================================================================ sign in, one paper */
  const c0 = await browser.newContext(desk(1280, 800));
  const p0 = await c0.newPage();
  watch(p0);
  await p0.goto(BASE + "/", { waitUntil: "networkidle" });
  await p0.locator(".in-head").getByRole("button", { name: /^Sign in$/ }).click();
  await p0.getByRole("button", { name: "Continue with Google" }).last().click();
  await p0.locator("#hm-h").waitFor({ timeout: 20000 });
  await sleep(1000);
  await p0.goto(BASE + "/papers", { waitUntil: "networkidle" });
  const handled = p0.getByRole("region", { name: /how your papers are handled/ });
  if (await handled.count()) {
    await handled.getByRole("button", { name: "I understand, continue" }).click();
    await handled.waitFor({ state: "detached", timeout: 8000 });
  }
  await p0.locator('input[type="file"]').waitFor({ state: "attached" });
  await p0.locator('input[type="file"]').setInputFiles({ name: "glaucoma_screening.pdf", mimeType: "application/pdf", buffer: makePdf(SAMPLE_PAPER, { title: "Glaucoma screening" }) });
  await p0.waitForFunction(() => document.querySelector(".dc")?.getAttribute("data-status") === "ready", null, { timeout: 60000 });
  const docId = (await (await p0.request.get(BASE + "/api/v1/documents")).json()).items.sort((a, b) => b.createdAt - a.createdAt)[0].id;
  const state = await c0.storageState();
  await c0.close();
  const api = (await browser.newContext({ storageState: state })).request;
  // what the server holds: a refusal or a busy Worker is tried again for a few seconds, then named (not read as a list that is not there)
  /** A page's tab (the panel's own tabs are tabs too: Notes, Highlights, References). */
  const pageTab = (p, name) => p.getByRole("tablist", { name: "Pages" }).getByRole("tab", { name, exact: true });
  const pagesOnServer = async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) {
      const r = await api.get(`${BASE}/api/v1/documents/${docId}/notebook`);
      if (r.ok()) return (await r.json()).pages;
      last = r.status();
      await sleep(500);
    }
    throw new Error(`GET .../notebook kept answering ${last}`);
  };
  const notesOf = async () => (await (await api.get(`${BASE}/api/v1/documents/${docId}/notes`)).json()).items;

  const openReader = async (vp, { theme = "light", ctx: given } = {}) => {
    const ctx = given ?? (await browser.newContext({ ...vp, storageState: state, colorScheme: "light" }));
    if (!given)
      await ctx.addInitScript((t) => {
        try {
          if (sessionStorage.getItem("__seeded")) return;
          sessionStorage.setItem("__seeded", "1");
          localStorage.setItem("theme", t);
        } catch {
          /* no storage */
        }
      }, theme);
    const page = await ctx.newPage();
    watch(page);
    await page.goto(BASE + "/papers/" + docId, { waitUntil: "networkidle" });
    await page.locator(".desk").waitFor({ timeout: 20000 });
    await page.locator(".pdfp-canvas[data-painted=true]").first().waitFor({ timeout: 30000 });
    await page.locator('[data-page="1"] .textLayer span').first().waitFor({ timeout: 20000 });
    await sleep(600);
    return { ctx, page };
  };
  const saved = (page) => page.locator(".nb-save").filter({ hasText: /^Saved/ }).waitFor({ timeout: 10000 });

  // NB_ONLY=ink runs only part 8 (ink on the pages), while it is worked on
  if (process.env.NB_ONLY !== "ink") {
  /* ================================================================ 1. the Notes tab; write and format */
  console.log("1. the Notes tab: write and format");
  {
    const { ctx, page } = await openReader(desk(1280, 800));
    const tabs = page.getByRole("tablist", { name: "Notes, highlights or references" }).getByRole("tab");
    ok(JSON.stringify((await tabs.allInnerTexts()).map((t) => t.replace(/\d+/g, "").trim())) === JSON.stringify(["Notes", "Highlights", "References"]), "the panel's tabs: Notes, Highlights, References, Notes first");
    ok((await tabs.first().getAttribute("aria-selected")) === "true", "Notes is the tab shown");
    await page.locator(".nb-bar").waitFor({ timeout: 10000 });
    ok((await page.locator(".nb-title").inputValue()) === "Notes", "a paper with no notebook shows one page, Notes");
    ok((await page.locator(".nb-field").first().getAttribute("placeholder")) === "Write here, or select text in the paper and choose Add to notes.", "the empty page says what to do, in its one line to write on");
    ok((await page.locator(".nb-field").count()) === 1, "with one empty text block, ready to write in");
    // one header: the title is the page's only title, beside its list of pages; one page menu; no separate "+ Text"
    ok((await page.locator(".nb-title").count()) === 1 && (await page.getByRole("button", { name: "Page actions" }).count()) === 1 && (await page.getByRole("button", { name: "Delete this page" }).count()) === 0 && (await page.locator(".nb-tabx").count()) === 1 && (await page.getByRole("tablist", { name: "Pages" }).getByRole("tab").allInnerTexts()).join() === "Notes", "the page's header: its title and one small menu (no trash: a page is deleted by the × on its tab); its tab in the row of pages");
    ok((await page.locator(".nb-addtext").count()) === 0 && (await page.locator(".nb-ghost").count()) === 0, "no separate + Text under the page: it ends on its empty line (Text is in the toolbar)");
    await sleep(1500);
    ok((await pagesOnServer()).length === 0, "opening the paper made nothing on the server");

    const field = page.locator(".nb-field").first();
    await field.click();
    await page.keyboard.type("# Methods");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Patch embedding is linear");
    // Ctrl+B on a word selected in the field
    await field.evaluate((el) => {
      const at = el.value.indexOf("linear");
      el.setSelectionRange(at, at + "linear".length);
    });
    await page.keyboard.press("Control+b");
    ok((await field.inputValue()).endsWith("**linear**"), `Ctrl+B makes the selection bold (${JSON.stringify((await field.inputValue()).slice(-14))})`);
    // the toolbar: Italic on a word selected with the keyboard
    await page.keyboard.press("End");
    await page.keyboard.type(" and fast");
    for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowLeft");
    const italic = page.getByRole("toolbar", { name: "Format" }).getByRole("button", { name: "Italic" });
    await italic.click();
    ok((await field.inputValue()).endsWith("*fast*"), "the toolbar's Italic wraps the selection, and the focus stays in the field");
    ok((await italic.getAttribute("aria-pressed")) === "true", "and says so (aria-pressed)");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("- first");
    await page.keyboard.press("Enter");
    ok((await field.inputValue()).endsWith("- first\n- "), "Enter at the end of a list item continues the list");
    await page.keyboard.type("second");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    ok((await field.inputValue()).endsWith("- second\n"), "Enter on an empty item ends the list");
    await page.keyboard.type("A ==mark== and <u>under</u> and <img src=x onerror=alert(1)>");
    await page.keyboard.press("Escape");
    await sleep(200);
    const block = page.locator(".nb-text").first();
    ok((await block.getAttribute("aria-label")) === "Text block 1, press Enter to edit" && (await page.evaluate(() => document.activeElement?.classList.contains("nb-text"))), "Esc closes the field and keeps the focus on the block, a region named for Enter to edit");
    const drawn = await block.evaluate((el) => ({ h: el.querySelector("h3")?.textContent, b: el.querySelector("strong")?.textContent, i: el.querySelector("em")?.textContent, li: el.querySelectorAll("ul > li").length, mark: el.querySelector("mark")?.textContent, u: el.querySelector("u")?.textContent, img: el.querySelectorAll("img, script").length, text: el.textContent }));
    ok(drawn.h === "Methods" && drawn.b === "linear" && drawn.i === "fast" && drawn.li === 2 && drawn.mark === "mark" && drawn.u === "under", `the Markdown is drawn as elements (${JSON.stringify({ ...drawn, text: undefined })})`);
    ok((await block.evaluate((el) => getComputedStyle(el.querySelector("ul")).listStyleType)) === "disc", "a bullet list shows its bullets (base.css takes them off every other list)");
    ok(drawn.img === 0 && drawn.text.includes("<img src=x onerror=alert(1)>"), "a picture tag with onerror is shown as the text that was typed, never as an element");
    await page.keyboard.press("Enter");
    ok(await page.locator(".nb-field").first().isVisible(), "Enter on the block opens it again");
    await page.keyboard.press("Escape");
    await saved(page);
    const srv = await pagesOnServer();
    ok(srv.length === 1 && srv[0].title === "Notes" && srv[0].rev >= 1 && srv[0].blocks[0].md.startsWith("# Methods\nPatch embedding is **linear**"), `writing made the page on the server (rev ${srv[0]?.rev}), and the save line says Saved`);
    await ctx.close();
  }

  /* ================================================================ 2. Add to notes: the pop-up, a card, a drag; In notes; p. N */
  console.log("2. Add to notes, In notes, back to the paper");
  {
    const { ctx, page } = await openReader(desk(1280, 800));
    await page.locator(".nb-bar").waitFor({ timeout: 10000 });
    const text = await pick(page, 1);
    const pop = page.getByRole("toolbar", { name: "The selected text" });
    await pop.waitFor();
    const names = await pop.getByRole("button").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? e.textContent.trim()));
    ok(JSON.stringify(names) === JSON.stringify(["Highlight as Key idea", "Highlight as Method", "Highlight as Question", "Highlight as Result", "Add to notes", "Explain", "Copy"]), `a selection's pop-up: the four meanings, Add to notes, Explain, Copy (${names.join(", ")})`);
    await pop.getByRole("button", { name: "Add to notes" }).click();
    const toast = page.locator(".desk-toast", { hasText: 'Added to "Notes"' });
    await toast.waitFor({ timeout: 8000 });
    ok((await toast.getByRole("button").allInnerTexts()).filter((t) => t.trim()).join(",") === "Undo", "a toast says Added to \"Notes\", with Undo (no Open on a wide screen)");
    const quote = page.locator(".nb-quote").first();
    await quote.waitFor();
    ok((await quote.getAttribute("aria-label")) === "Key idea, page 1" && (await quote.innerText()).includes(text.slice(0, 20)), `the highlight is a quote block on the open page, its meaning in words (${await quote.getAttribute("aria-label")})`);
    ok((await notesOf()).length === 1, "and the selection was highlighted first, in the meaning chosen");
    await toast.getByRole("button", { name: "Undo" }).click();
    await page.locator(".nb-quote").waitFor({ state: "detached", timeout: 5000 });
    ok(true, "Undo takes the quote out of the notes");
    // a highlight, clicked: Add to notes, then In notes
    ok(await page.evaluate(() => getSelection().isCollapsed), "the selection is let go once it is a highlight in the notes");
    await page.locator('[data-page="1"] .pdfp-hl').first().waitFor();
    const mark = await page.locator('[data-page="1"] .pdfp-hl').first().boundingBox();
    await page.mouse.click(mark.x + mark.width / 2, mark.y + mark.height / 2);
    const hpop = page.getByRole("toolbar", { name: /^Highlight on page 1/ });
    await hpop.waitFor();
    await hpop.getByRole("button", { name: "Add to notes" }).click();
    await page.locator(".nb-quote").first().waitFor();
    await sleep(300);
    await page.mouse.click(mark.x + mark.width / 2, mark.y + mark.height / 2);
    await hpop.waitFor();
    ok((await hpop.getByRole("button", { name: "In notes" }).count()) === 1, "a highlight in the notes says In notes in its pop-up");
    await page.keyboard.press("Escape");
    // a card of the Highlights tab: In notes, and Add to notes for another
    await page.getByRole("tab", { name: /^Highlights/ }).click();
    ok((await page.locator(".note-innotes").count()) === 1, "its card in the Highlights tab says In notes");
    await pick(page, 2);
    await pop.waitFor();
    await pop.getByRole("button", { name: "Highlight as Method" }).click();
    await page.locator('.note[data-color="green"]').waitFor({ timeout: 8000 });
    await page.locator('.note[data-color="green"]').getByRole("button", { name: /^Add the highlight on page 1 to your notes/ }).click();
    await page.locator(".desk-toast", { hasText: "Added to" }).waitFor();
    await page.locator('.note[data-color="green"] .note-innotes').waitFor({ timeout: 5000 });
    ok(true, "Add to notes on a card, and the card then says In notes");
    await page.locator('.note[data-color="green"] .note-innotes').click();
    await page.locator("#desk-tabpanel-notes:not([hidden])").waitFor();
    await untilInPage(page, () => !!document.querySelector(".nb-block[data-flash]"), undefined, 5000);
    ok(true, "In notes opens the Notes tab and brings the block into view (it flashes)");
    // a drag from the paper: a selection carries its page and words, a drop puts a quote where it falls
    const dragged = await page.evaluate(async () => {
      const layer = document.querySelector('[data-page="1"] .textLayer');
      const sp = [...layer.querySelectorAll("span")].filter((x) => (x.textContent ?? "").trim().length > 12)[3];
      const r = document.createRange();
      r.selectNodeContents(sp);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      const dt = new DataTransfer();
      sp.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: dt }));
      const data = dt.getData("application/x-sodhsetu-quote");
      const target = document.querySelector(".nb-blocks");
      const drop = new DataTransfer();
      drop.setData("application/x-sodhsetu-quote", data);
      const box = target.getBoundingClientRect();
      target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: drop, clientX: box.left + 40, clientY: box.top + 2 }));
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: drop, clientX: box.left + 40, clientY: box.top + 2 }));
      return { data, words: sp.textContent.trim() };
    });
    const d = JSON.parse(dragged.data || "{}");
    ok(d.page === 1 && d.quote === dragged.words.replace(/\s+/g, " ") && d.noteId === null, `a selection dragged from the paper carries application/x-sodhsetu-quote (${dragged.data.slice(0, 60)}…)`);
    await until(async () => (await page.locator(".nb-quote").count()) === 3, { ms: 8000 });
    ok((await page.locator(".nb-block").first().getAttribute("data-kind")) === "quote" && (await page.locator(".nb-quote").first().innerText()).includes(dragged.words.slice(0, 16)), "dropped at the top of the page, it is a quote there, highlighted first");
    // p. N: back to the paper (Notes view: to Split)
    await page.getByRole("radio", { name: "Notes" }).click();
    await sleep(300);
    await page.locator(".nb-quote .nb-go").first().click();
    await sleep(500);
    ok((await page.locator(".desk").getAttribute("data-view")) === "split" && (await page.locator("#dw-panel-paper").isVisible()), "p. N from the Notes view switches to Split, to the paper");
    await saved(page);
    await ctx.close();
  }

  /* ================================================================ 3. pages and blocks */
  console.log("3. pages and blocks");
  {
    const { ctx, page } = await openReader(desk(1280, 800));
    await page.locator(".nb-bar").waitFor({ timeout: 10000 });
    // + Page opens "Choose paper for the new page": four cards; a card makes the page on that paper and puts the cursor in its title
    await page.getByRole("button", { name: "Add a page" }).click();
    const picker = page.getByRole("dialog", { name: "Choose paper for the new page" });
    await picker.waitFor();
    ok(JSON.stringify((await picker.locator(".nb-papercard").allInnerTexts()).map((t) => t.trim())) === JSON.stringify(["Plain", "Ruled", "Dotted", "Graph"]), "+ Page: Choose paper for the new page, with four papers");
    await page.keyboard.press("Escape");
    ok((await picker.count()) === 0, "Esc closes the paper picker");
    await page.getByRole("button", { name: "Add a page" }).click();
    await picker.getByRole("button", { name: "Ruled" }).click();
    const title = page.getByRole("textbox", { name: "Page title" });
    ok((await title.inputValue()) === "Page 2" && (await page.evaluate(() => document.activeElement?.classList.contains("nb-title"))) && (await page.locator(".nb-scroll").getAttribute("data-style")) === "ruled", "a paper card makes the page on that paper and focuses its title");
    await title.fill("Results");
    // Ruled: the rules are one --nb-line apart, and a line of text is one --nb-line high, so the text sits on them
    const rhythm = await page.locator(".nb-field").first().evaluate((el) => {
      const probe = document.createElement("div");
      probe.style.height = "var(--nb-line)";
      el.closest(".nb-scroll").append(probe);
      const line = probe.getBoundingClientRect().height;
      probe.remove();
      const cs = getComputedStyle(el);
      return { line, lh: parseFloat(cs.lineHeight), padTop: parseFloat(cs.paddingTop), bg: cs.backgroundImage };
    });
    ok(rhythm.line > 0 && Math.abs(rhythm.lh - rhythm.line) < 0.5 && rhythm.padTop === 0 && rhythm.bg.startsWith("repeating-linear-gradient") && rhythm.bg.includes(`${Math.round(rhythm.line)}px`), `Ruled: the line height of the text is --nb-line (${rhythm.lh} px = ${rhythm.line} px) and the rules repeat at it`);
    // "+" sits right after the last tab, as a browser's new tab button
    const plus = await page.getByRole("button", { name: "Add a page" }).boundingBox();
    const lastTab = await page.getByRole("tablist", { name: "Pages" }).getByRole("tab").last().boundingBox();
    ok(plus && lastTab && plus.x - (lastTab.x + lastTab.width) < 12 && plus.x > lastTab.x, `"+" (Add a page) is right after the last tab (${Math.round(plus.x - (lastTab.x + lastTab.width))} px)`);
    // the toolbar: the basic actions in one row; More opens the rest, the papers among them
    const basic = await page.locator(".nb-tools-main").getByRole("button").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    ok(JSON.stringify(basic) === JSON.stringify(["Bold", "Italic", "Mark", "Bullet list", "Quote", "Capture", "Draw", "Image", "More formatting and paper"]), `the basic row: B, I, Mark, bullet list, Quote, Capture, Draw, Image, and More (${basic.join(", ")})`);
    const more = page.getByRole("button", { name: "More formatting and paper" });
    ok((await more.getAttribute("aria-expanded")) === "false" && (await page.getByRole("button", { name: "Heading" }).count()) === 0, "Heading, Underline, the numbered list, Text and the papers wait behind More");
    await more.click();
    ok((await more.getAttribute("aria-expanded")) === "true" && (await page.getByRole("button", { name: "Numbered list" }).count()) === 1, "More opens them (aria-expanded)");
    // underline (the owner's report of 20 Nov): U on a selection writes ++words++, shown underlined at once while it is written, and never as "<u>"
    const uf = page.locator(".nb-field").last();
    await uf.click();
    await page.keyboard.type("plain underlined");
    for (let k = 0; k < "underlined".length; k++) await page.keyboard.press("Shift+ArrowLeft");
    await page.getByRole("button", { name: "Underline" }).click();
    // the field is now drawn over its styled source (.nb-edit): read it there
    const ufield = page.locator(".nb-edit .nb-field").last();
    await ufield.waitFor({ timeout: 4000 });
    ok((await ufield.inputValue()).endsWith("plain ++underlined++"), `U writes ++underlined++ (${JSON.stringify((await ufield.inputValue()).slice(-24))})`);
    const mirror = page.locator(".nb-edit .nb-mirror").last();
    const seen = await mirror.evaluate((el) => {
      const u = [...el.querySelectorAll("[data-u]")].find((x) => !x.classList.contains("nb-mk"));
      const field = el.parentElement.querySelector("textarea");
      return { u: u?.textContent, line: u ? getComputedStyle(u).textDecorationLine : "", clear: getComputedStyle(field).color, text: el.textContent };
    });
    ok(seen.u === "underlined" && seen.line.includes("underline") && seen.clear === "rgba(0, 0, 0, 0)" && !seen.text.includes("<u>"), `while it is written the words show underlined, no "<u>" anywhere (${JSON.stringify({ u: seen.u, line: seen.line })})`);
    await shot(page, "underline-while-writing");
    await page.keyboard.press("Escape");
    await sleep(200);
    const ublock = page.locator(".nb-text").filter({ hasText: "plain underlined" }).first();
    ok((await ublock.locator("u").textContent()) === "underlined" && !(await ublock.innerText()).includes("+") && !(await ublock.innerText()).includes("<u>"), "drawn, it is an underline element, with no mark left in the text");
    await shot(page, "underline-drawn");
    const papers = page.getByRole("group", { name: "Paper" }).getByRole("button");
    ok(JSON.stringify(await papers.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))) === JSON.stringify(["Plain paper", "Ruled paper", "Dotted paper", "Graph paper"]), "the toolbar has the four papers");
    await page.getByRole("button", { name: "Graph paper" }).click();
    ok((await page.locator(".nb-scroll").getAttribute("data-style")) === "grid" && (await page.getByRole("button", { name: "Graph paper" }).getAttribute("aria-pressed")) === "true", "a paper chosen in the toolbar is drawn");
    // the page tabs; the page's small menu moves it
    const tabs = page.getByRole("tablist", { name: "Pages" }).getByRole("tab");
    ok(JSON.stringify(await tabs.allInnerTexts()) === JSON.stringify(["Notes", "Results"]) && (await tabs.nth(1).getAttribute("aria-selected")) === "true", "the pages are tabs, the open one selected");
    await page.getByRole("button", { name: "Page actions" }).click();
    const menu = page.getByRole("menu", { name: "Page actions" });
    ok(JSON.stringify((await menu.getByRole("menuitem").allInnerTexts()).map((t) => t.trim())) === JSON.stringify(["Move left", "Move right", "Rename", "Delete page"]), "the page's small menu: Move left, Move right, Rename, Delete page");
    await menu.getByRole("menuitem", { name: "Move left" }).click();
    await until(async () => JSON.stringify(await tabs.allInnerTexts()) === JSON.stringify(["Results", "Notes"]), { ms: 4000, what: "Results to be the first tab" });
    ok(true, "Move left: Results is the first tab");
    await sleep(1600);
    let srv = await pagesOnServer();
    ok(srv.map((p) => p.title).join(",") === "Results,Notes" && srv[0].style === "grid", `the rename, the paper and the move are saved (${srv.map((p) => `${p.title}/${p.style}`).join(", ")})`);
    // the tabs by keyboard: the arrows move, Enter opens
    await tabs.nth(0).focus();
    await page.keyboard.press("ArrowRight");
    ok(await page.evaluate(() => document.activeElement?.textContent?.trim() === "Notes"), "→ moves to the next tab");
    await page.keyboard.press("Enter");
    await until(async () => (await page.locator(".nb-title").inputValue()) === "Notes", { ms: 4000, what: "the Notes page to open" });
    ok((await tabs.nth(1).getAttribute("aria-selected")) === "true", "Enter opens it");
    // a block's handle and its one menu are hidden until it is pointed at or holds the focus (opacity, so nothing moves)
    const firstBlock = page.locator(".nb-block").first();
    const shown = (b) => b.evaluate((el) => [el.querySelector(".nb-handle"), el.querySelector(".nb-blockmenu")].map((x) => getComputedStyle(x).opacity).join(","));
    await page.mouse.move(2, 400);
    await page.evaluate(() => document.activeElement?.blur());
    await sleep(300);
    const before = await shown(firstBlock);
    const box0 = await firstBlock.boundingBox();
    await firstBlock.hover();
    await sleep(300);
    const hovered = await shown(firstBlock);
    const box1 = await firstBlock.boundingBox();
    ok(before === "0,0" && hovered === "1,1" && box0.height === box1.height && (await firstBlock.locator(".nb-blockmenu button").count()) === 1, `a block's handle and its one menu show when it is pointed at, and nothing moves (${before} then ${hovered})`);
    await page.mouse.move(2, 400);
    // blocks: Alt+arrow moves one, Delete with Undo
    const handles = page.locator(".nb-handle");
    const n = await handles.count();
    const lastId = await page.locator(".nb-block").nth(n - 1).getAttribute("data-block");
    // the page just chosen settles first (it may put the cursor in its block): the handle is focused, and checked to be, before the key
    const onHandle = () => page.evaluate(() => !!document.activeElement?.classList.contains("nb-handle"));
    await until(async () => (await handles.nth(n - 1).focus(), await onHandle()), { ms: 5000, what: "the last block's handle to keep the focus" });
    await page.keyboard.press("Alt+ArrowUp");
    const moved = await until(async () => (await page.locator(".nb-block").nth(n - 2).getAttribute("data-block")) === lastId, { ms: 4000 });
    ok(moved && (await onHandle()), "Alt+Up moves the block one place up, and the focus stays on its handle");
    // the moved block is put back in the page, so its controls fade in again (0.15 s): waited for
    ok(!!(await until(async () => (await shown(page.locator(".nb-block").nth(n - 2))) === "1,1", { ms: 2000 })), "a block that holds the focus shows its handle and menu (the keyboard reaches them)");
    ok((await handles.nth(n - 2).getAttribute("aria-label")) === `Move block, position ${n - 1} of ${n}`, "the handle says its position");
    await page.getByRole("button", { name: `Actions of block ${n - 1}` }).click();
    await page.getByRole("menuitem", { name: "Delete block" }).click();
    ok((await page.locator(".nb-block").count()) === n - 1, "Delete block takes it out");
    await page.locator(".desk-toast", { hasText: "Block deleted" }).getByRole("button", { name: "Undo" }).click();
    ok((await page.locator(".nb-block").count()) === n && (await page.locator(".nb-block").nth(n - 2).getAttribute("data-block")) === lastId, "Undo puts it back where it was");
    // delete a page, and Undo
    await pageTab(page, "Results").click();
    const tabX = page.locator(".nb-tabwrap").filter({ has: page.getByRole("tab", { name: "Results", exact: true }) }).locator(".nb-tabx");
    ok(await tabX.isVisible(), "the open tab shows its × (Delete this page)");
    await tabX.click();
    await page.locator(".desk-toast", { hasText: 'Deleted "Results"' }).waitFor();
    await until(async () => (await pagesOnServer()).length === 1, { ms: 6000 });
    ok(true, "the × on the tab deletes the page: gone from the server too");
    await page.locator(".desk-toast", { hasText: 'Deleted "Results"' }).getByRole("button", { name: "Undo" }).click();
    await until(async () => (await pagesOnServer()).some((p) => p.title === "Results" && p.style === "grid"), { ms: 8000 });
    ok((await page.locator(".nb-title").inputValue()) === "Results", "Undo brings the page back, its style and blocks with it");
    // a reload keeps everything
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".nb-bar").waitFor({ timeout: 15000 });
    ok((await page.locator(".nb-title").inputValue()) === "Results" && (await page.locator(".nb-scroll").getAttribute("data-style")) === "grid", "a reload opens the page last used, as it was");
    srv = await pagesOnServer();
    ok(srv.length === 2, "two pages after all that");
    // Markdown out: Export ▾, all pages, Markdown
    await page.locator(".nb-export").click();
    await page.getByRole("menu", { name: "Download" }).getByRole("menuitemradio", { name: "All pages" }).click();
    const dl = page.waitForEvent("download");
    await page.getByRole("menu", { name: "Download" }).getByRole("menuitem", { name: "Markdown", exact: true }).click();
    const file = await dl;
    const md = readFileSync(await file.path(), "utf8");
    ok(/^notes-.+-\d{4}-\d\d-\d\d\.md$/.test(file.suggestedFilename()) && md.startsWith("# ") && md.includes("\n## Results\n") && md.includes("\n## Notes\n") && /> \(Key idea, p\. 1\)/.test(md) && md.includes("### Methods"), `Download all pages: one Markdown file, quotes with their meaning and page (${file.suggestedFilename()})`);
    await ctx.close();
  }

  /* ================================================================ 3b. the notes polish (19 Nov): page names, the header, reordering by keyboard and by drag, All pages */
  console.log("3b. page names, reorder, All pages");
  {
    const { ctx, page } = await openReader(desk(1280, 800));
    await page.locator(".nb-bar").waitFor({ timeout: 10000 });
    const tabs = page.getByRole("tablist", { name: "Pages" }).getByRole("tab");
    const order = async () => (await tabs.allInnerTexts()).map((t) => t.trim()).join(",");
    await until(async () => (await order()) === "Results,Notes", { ms: 6000, what: "the tabs Results, Notes" });
    // the header row: one quiet button style (no Comments without sharing); Export and the page's menu are the same 32 px buttons
    const hb = await page.locator(".nb-bar").evaluate((bar) => [...bar.querySelectorAll("button")].map((b) => ({ c: b.className, h: Math.round(b.getBoundingClientRect().height) })));
    ok(hb.length === 2 && hb.every((b) => b.c.includes("nb-hbtn") && b.h === 32) && (await page.getByRole("button", { name: /^Comments/ }).count()) === 0, `the page header: Export and ⋯ in one quiet style, 32 px, no Comments when the paper is not shared (${JSON.stringify(hb)})`);
    // keyboard: Ctrl+Shift+→ on a focused tab moves it, the focus stays on it, and the move is said
    await pageTab(page, "Results").focus();
    await page.keyboard.press("Control+Shift+ArrowRight");
    await until(async () => (await order()) === "Notes,Results", { ms: 4000, what: "Results to move right" });
    ok(await page.evaluate(() => document.activeElement?.getAttribute("role") === "tab" && document.activeElement.textContent.trim() === "Results"), "Ctrl+Shift+→ moves the tab one place, and the focus stays on it");
    await until(async () => ((await page.locator("[data-announcer]").allTextContents()).join(" ")).includes("Page moved to place 2 of 2"), { ms: 3000, what: "the move to be said" });
    ok(true, "the move is said: Page moved to place 2 of 2");
    // drag by pointer: Results lifted (a mouse after 5 px), a line where it goes, dropped first
    const r = await pageTab(page, "Results").boundingBox();
    const n = await pageTab(page, "Notes").boundingBox();
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(r.x + r.width / 2 - ((r.x + r.width / 2 - (n.x + 6)) * i) / 8, r.y + r.height / 2);
    ok((await page.locator(".nb-tabwrap[data-lifted]").count()) === 1 && (await page.locator('.nb-tabwrap[data-line="before"]').count()) === 1, "a dragged tab is lifted, and a line shows where it will go");
    if (process.env.NB_SHOTS) await page.locator("#dw-panel-side").screenshot({ path: `${process.env.NB_SHOTS}/tab-dragging.png` });
    await page.mouse.up();
    await until(async () => (await order()) === "Results,Notes", { ms: 4000, what: "the drag to put Results first" });
    await sleep(1600);
    let srv = await pagesOnServer();
    ok(srv.map((p) => p.title).join(",") === "Results,Notes", `the order made by keyboard and drag is saved (${srv.map((p) => p.title).join(",")})`);
    // new pages are named Page N (the next number no page shows); six pages overflow the row: All pages lists them
    for (let k = 0; k < 4; k++) {
      await page.getByRole("button", { name: "Add a page" }).click();
      await page.getByRole("dialog", { name: "Choose paper for the new page" }).getByRole("button", { name: "Plain" }).click();
      await sleep(250);
    }
    ok((await order()) === "Results,Notes,Page 3,Page 4,Page 5,Page 6" && (await page.locator(".nb-title").inputValue()) === "Page 6", `new pages are named Page N, not "Untitled page" (${await order()})`);
    const widest = await tabs.evaluateAll((els) => Math.max(...els.map((e) => e.getBoundingClientRect().width)));
    const tabH = await tabs.first().evaluate((e) => e.getBoundingClientRect().height);
    ok(widest <= 11 * 16 + 1 && Math.round(tabH) === 36, `the tabs are at most 11 rem wide and 36 px high (${Math.round(widest)} px, ${tabH} px)`);
    // a narrow Split panel, so the six do not fit
    await page.setViewportSize({ width: 1024, height: 800 });
    const all = page.getByRole("button", { name: /^All pages/ });
    await all.waitFor({ timeout: 4000 });
    ok((await page.locator(".nb-pagetabs").getAttribute("data-more")) !== null, "six tabs overflow the row: an edge fade, and an All pages button before +");
    await all.click();
    const list = page.getByRole("dialog", { name: "All pages" });
    await list.waitFor();
    // its list is a chunk of its own (NbAllPages.tsx)
    await list.locator(".nb-ap-name").first().waitFor({ timeout: 5000 });
    ok(JSON.stringify((await list.locator(".nb-ap-name").allInnerTexts()).map((t) => t.trim())) === JSON.stringify(["Results", "Notes", "Page 3", "Page 4", "Page 5", "Page 6"]) && (await list.locator('[aria-current="page"]').innerText()).trim() === "Page 6", "All pages lists every page in order, the open one marked");
    await sleep(200);
    if (process.env.NB_SHOTS) await page.locator("#dw-panel-side").screenshot({ path: `${process.env.NB_SHOTS}/tabs-overflow-allpages.png` });
    await axe(page, "All pages", ".nb-pop[role=dialog]");
    // All pages reorders by drag or by its grip's keys (reader-ux.mjs covers both); here Alt+↑ on Page 6's grip moves it one place, the focus staying on the grip
    await list.getByRole("button", { name: "Reorder Page 6" }).focus();
    await page.keyboard.press("Alt+ArrowUp");
    await until(async () => (await order()) === "Results,Notes,Page 3,Page 4,Page 6,Page 5", { ms: 4000, what: "Page 6 to move up" });
    ok(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Reorder Page 6"), "Alt+↑ on a row's grip in All pages moves it, and the focus stays on the grip");
    await list.getByRole("button", { name: "Page 3", exact: true }).click();
    await until(async () => (await page.locator(".nb-title").inputValue()) === "Page 3", { ms: 4000, what: "Page 3 to open" });
    ok((await list.count()) === 0, "a page chosen in All pages opens, and the list closes");
    await sleep(1600);
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".nb-bar").waitFor({ timeout: 15000 });
    await until(async () => (await order()) === "Results,Notes,Page 3,Page 4,Page 6,Page 5", { ms: 6000, what: "the order after a reload" });
    ok(true, "a reload keeps the new order");
    // a page's paper from its tab (21 Nov): the small picture of the paper is the control; four papers drawn small, the page's ticked; arrows, Enter, Esc; Alt+Down from the tab
    {
      const icon = page.locator('.nb-tabwrap:has(#nbt-' + srv.find((p) => p.title === "Results").id + ') button.nb-tabsw');
      ok((await icon.getAttribute("aria-hidden")) === "true" && (await icon.getAttribute("tabindex")) === "-1" && (await icon.getAttribute("title")) === "Page style: Graph. Change", "the tab's paper is a button beside the tab, out of the tab order and hidden from assistive technology as the × is (titled Page style: Graph. Change)");
      const desc = await pageTab(page, "Results").evaluate((t) => t.getAttribute("aria-describedby").split(" ").map((id) => document.getElementById(id)?.textContent.trim()).join(" "));
      ok(desc.startsWith("Graph paper.") && desc.includes("Alt+Down arrow changes the page's paper."), `the tab says its paper and the key (${desc})`);
      await icon.click();
      const menu = page.getByRole("menu", { name: "Paper for Results" });
      await menu.waitFor({ timeout: 4000 });
      const items = menu.getByRole("menuitemradio");
      ok(JSON.stringify((await items.allInnerTexts()).map((t) => t.trim())) === JSON.stringify(["Plain", "Ruled", "Dotted", "Graph"]) && (await menu.getByRole("menuitemradio", { checked: true }).innerText()).trim() === "Graph", "a click opens four papers drawn small, the page's ticked");
      ok(await page.evaluate(() => document.activeElement?.getAttribute("aria-checked") === "true"), "the focus is on the page's paper");
      await sleep(250);
      if (process.env.STYLE_SHOTS) {
        for (const theme of ["light", "dark", "read"]) {
          await setTheme(page, theme, 300);
          await page.locator(".nb-tabsrow").screenshot({ path: `${process.env.STYLE_SHOTS}/picker-${theme}.png` }).catch(() => {});
          await page.locator("#dw-panel-side").screenshot({ path: `${process.env.STYLE_SHOTS}/picker-${theme}-panel.png` });
        }
        await setTheme(page, "light", 300);
      }
      await axe(page, "the paper picker", ".nb-stylepick");
      await page.keyboard.press("ArrowLeft");
      ok(await page.evaluate(() => document.activeElement?.textContent.trim() === "Dotted"), "← moves to the paper before (Dotted)");
      await page.keyboard.press("Enter");
      const swatch = () => icon.locator(".nb-sw").getAttribute("data-style");
      await until(async () => (await swatch()) === "dotted", { ms: 3000, what: "the page to be dotted" });
      // the picker hands the focus back to the tab in a task after it closes (NbTabs onClose: setTimeout 0, once the picker has gone), so the check waits for it rather than reading it at once
      const tabId = await pageTab(page, "Results").getAttribute("id");
      const focusBack = () => untilInPage(page, (id) => document.activeElement?.id === id, tabId, 2000).then(() => true, () => false);
      ok((await menu.count()) === 0 && (await focusBack()), "Enter takes it at once (on a page that is not the open one too): its tab shows Dotted, the picker closes, the focus goes back to the tab");
      await until(async () => (await pagesOnServer()).find((p) => p.title === "Results")?.style === "dotted", { ms: 8000, what: "Dotted to be saved" });
      ok(true, "the paper chosen from the tab is saved");
      // Alt+Down on the tab opens it; Esc closes it and changes nothing
      await pageTab(page, "Results").focus();
      await page.keyboard.press("Alt+ArrowDown");
      await menu.waitFor({ timeout: 3000 });
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Escape");
      const back = await focusBack();
      const after = { open: await menu.count(), paper: await swatch(), focus: back ? "tab" : await page.evaluate(() => document.activeElement?.getAttribute("role") ?? document.activeElement?.tagName) };
      ok(after.open === 0 && after.paper === "dotted" && after.focus === "tab", `Alt+Down on the tab opens it; Esc closes it, changes nothing, and the focus is back on the tab (${JSON.stringify(after)})`);
      // a press outside closes it; a click on a paper takes it (back to Graph, which the parts after this expect)
      await icon.click();
      await menu.waitFor();
      const sb = await page.locator(".nb-scroll").boundingBox();
      await page.mouse.click(sb.x + sb.width / 2, sb.y + sb.height - 20);
      ok((await menu.count()) === 0, "a press outside closes it");
      await icon.click();
      await menu.getByRole("menuitemradio", { name: "Graph" }).click();
      await until(async () => (await pagesOnServer()).find((p) => p.title === "Results")?.style === "grid", { ms: 8000, what: "Graph to be saved" });
      ok((await swatch()) === "grid", "a click on a paper takes it");
      // the page's menu keeps its Paper items
      await pageTab(page, "Results").click();
      await page.getByRole("button", { name: "Page actions" }).click();
      ok((await page.getByRole("menu", { name: "Page actions" }).getByRole("menuitemradio", { name: "Graph" }).getAttribute("aria-checked")) === "true", "the page's menu still has the papers, Graph ticked");
      await page.keyboard.press("Escape");
    }
    // the extra pages go (by the API), so the parts after this find the two pages they expect
    srv = await pagesOnServer();
    for (const p of srv.filter((x) => /^Page \d$/.test(x.title))) await api.delete(`${BASE}/api/v1/documents/${docId}/notebook/pages/${p.id}`, { headers: { Origin: BASE } });
    ok((await pagesOnServer()).length === 2, "the extra pages are deleted again");
    await ctx.close();
  }

  /* ================================================================ 4. offline, then back; two tabs on one page */
  console.log("4. offline, and two windows");
  {
    const { ctx, page } = await openReader(desk(1280, 800));
    await page.locator(".nb-bar").waitFor({ timeout: 10000 });
    await pageTab(page, "Notes").click();
    await ctx.setOffline(true);
    // the end of the page: its empty last block, or the line that becomes one at the first key
    await page.locator(".nb-ghost, .nb-blocks > .nb-block:last-child .nb-field").last().click();
    await page.keyboard.type("written without a connection");
    await page.keyboard.press("Escape");
    await page.locator(".nb-save", { hasText: "Offline: kept on this device" }).waitFor({ timeout: 8000 });
    ok(true, "offline: the save line says Offline: kept on this device");
    // the line says Offline when the save fails; the copy is written to IndexedDB just after, so it is waited for
    const kept = () =>
      page.evaluate(async (id) => {
        const db = await new Promise((res) => { const r = indexedDB.open("scholar"); r.onsuccess = () => res(r.result); });
        return new Promise((res) => { const g = db.transaction("pendingInk").objectStore("pendingInk").get(`nb:${id}`); g.onsuccess = () => res(!!g.result); });
      }, docId);
    ok(await until(kept, { ms: 5000 }), "and the page waits in IndexedDB");
    await ctx.setOffline(false);
    await saved(page);
    ok((await pagesOnServer()).some((p) => p.blocks.some((b) => b.md === "written without a connection")), "back online, it is sent");

    // two tabs on one page: each changes a different block, then both the same one
    const { page: other } = await openReader(desk(1280, 800), { ctx });
    await other.locator(".nb-bar").waitFor({ timeout: 10000 });
    const edit = async (p, k, words) => {
      await p.locator(".nb-text").nth(k).click();
      await p.keyboard.press("Control+End");
      await p.keyboard.type(words);
      await p.keyboard.press("Escape");
    };
    await edit(page, 0, " (tab one)");
    await saved(page);
    await edit(other, 1, " (tab two)");
    await saved(other).catch(() => {});
    await sleep(800);
    const notes1 = (await pagesOnServer()).find((p) => p.title === "Notes");
    const all = notes1.blocks.filter((b) => b.kind === "text").map((b) => b.md).join("|");
    ok(all.includes("(tab one)") && all.includes("(tab two)"), "two tabs, two blocks changed: both are kept (merged by block id)");
    // both change the same block at once. With live updates (LIVE on) a change saved in one tab reaches the other before it types, so there is nothing to clash; a clash needs two
    // changes that cross: a third window, offline, changes the block while this one saves it, then comes back
    const { ctx: offCtx, page: away } = await openReader(desk(1280, 800));
    await away.locator(".nb-bar").waitFor({ timeout: 10000 });
    // a window opens on the first page of the list, which is no longer the page the other windows write in (earlier sections made pages): open that one, or the two never touch the same block
    await pageTab(away, "Notes").click();
    await away.locator(".nb-title").filter({ hasText: /^Notes$/ }).first().waitFor({ timeout: 5000 }).catch(() => {});
    await offCtx.setOffline(true);
    await edit(away, 0, " two again");
    await away.locator(".nb-save", { hasText: "Offline: kept on this device" }).waitFor({ timeout: 8000 });
    await edit(page, 0, " one again");
    await saved(page);
    // `saved` can see the "Saved" of the earlier edit before this one has been sent: wait until the server has it, or the offline window may save first (no clash for it; the toast then goes to this one)
    for (let k = 0; k < 40; k++) {
      const md = (await pagesOnServer()).find((p) => p.title === "Notes")?.blocks.find((b) => b.kind === "text")?.md ?? "";
      if (md.includes("one again")) break;
      await sleep(250);
    }
    await offCtx.setOffline(false);
    await away.locator(".desk-toast", { hasText: "Updated from another window" }).waitFor({ timeout: 15000 });
    ok(true, "both windows changed the same block at once: the one that saves second is told Updated from another window");
    await sleep(1500);
    const first = (await pagesOnServer()).find((p) => p.title === "Notes").blocks.find((b) => b.kind === "text").md;
    ok(first.includes("two again"), "and its text wins");
    await offCtx.close();
    await ctx.close();
  }

  /* ================================================================ 5. a phone: Paper view, Add to notes, the toast's Open; no sideways scroll */
  console.log("5. a phone");
  {
    const { ctx, page } = await openReader(phone(390, 844));
    ok((await page.locator(".desk").getAttribute("data-view")) === "paper", "a phone opens on Paper");
    await pick(page, 0); // lines 1 and 2 of page 1 are highlights already (section 2); the title line is not
    const pop = page.locator(".desk-pop");
    await pop.waitFor();
    await pop.getByRole("button", { name: "Add to notes" }).click();
    const toast = page.locator(".desk-toast", { hasText: "Added to" });
    await toast.waitFor({ timeout: 10000 });
    ok(JSON.stringify((await toast.locator(".desk-toast-act").allInnerTexts()).map((t) => t.trim())) === JSON.stringify(["Undo", "Open"]), "on a phone in Paper view the toast has Undo and Open");
    await toast.getByRole("button", { name: "Open" }).click();
    await sleep(500);
    ok((await page.locator(".desk").getAttribute("data-view")) === "notes" && (await page.locator("#desk-tabpanel-notes").isVisible()), "Open switches to Notes, on the Notes tab");
    // the toolbar on a phone: the basic actions in ONE row (it scrolls sideways with a fade, never wraps), every button 44 px or more
    const bar = await page.locator(".nb-tools-main").evaluate((row) => {
      const bs = [...row.querySelectorAll(".nb-tool")].map((b) => b.getBoundingClientRect());
      return { rows: new Set(bs.map((b) => Math.round(b.top))).size, small: Math.min(...bs.map((b) => Math.min(b.width, b.height))), scrolls: row.scrollWidth > row.clientWidth, fade: row.dataset.more ?? "" };
    });
    ok(bar.rows === 1 && bar.small >= 44 && (!bar.scrolls || bar.fade === "end"), `the toolbar on a phone: one row of basic actions, 44 px each, scrolling with a fade when it does not fit (${JSON.stringify(bar)})`);
    // a tab's paper on a phone: 44 px to press, and its picker inside the screen
    {
      const icon = page.locator('.nb-tabwrap:has(.nb-pagetab[aria-selected="true"]) button.nb-tabsw');
      const ib = await icon.boundingBox();
      ok(ib && ib.width >= 44 && ib.height >= 44, `a tab's paper is 44 px to press on a phone (${ib && `${Math.round(ib.width)} by ${Math.round(ib.height)}`})`);
      await icon.click();
      const pk = page.locator(".nb-stylepick");
      await pk.waitFor();
      await sleep(250);
      const pb = await pk.boundingBox();
      const items = await pk.getByRole("menuitemradio").evaluateAll((els) => Math.min(...els.map((e) => e.getBoundingClientRect().height)));
      ok(pb && pb.x >= 0 && pb.x + pb.width <= 390 && items >= 44, `the picker is inside the screen, its papers 44 px high (${pb && Math.round(pb.x)} to ${pb && Math.round(pb.x + pb.width)}; ${Math.round(items)} px)`);
      if (process.env.STYLE_SHOTS) await page.screenshot({ path: `${process.env.STYLE_SHOTS}/picker-phone.png` });
      await axe(page, "the paper picker on a phone", ".nb-stylepick");
      await page.keyboard.press("Escape");
    }
    // the Highlights chips on a phone: one line, no meaning with none
    await page.getByRole("tab", { name: /^Highlights/ }).click();
    const chipRow = await page.locator(".hl-filter").evaluate((row) => ({ tops: new Set([...row.children].map((c) => Math.round(c.getBoundingClientRect().top))).size, zero: [...row.querySelectorAll(".hl-chip")].some((c) => /\b0\s*$/.test(c.textContent.trim())) }));
    ok(chipRow.tops === 1 && !chipRow.zero, `the Highlights chips on a phone: one line, none for a meaning with no highlight (${JSON.stringify(chipRow)})`);
    await page.getByRole("tab", { name: /^Notes/ }).click();
    ok(await noSideways(page), "no sideways scroll in the notebook on a phone");
    await page.locator(".nb-quote .nb-go").first().click();
    await sleep(400);
    ok((await page.locator(".desk").getAttribute("data-view")) === "paper", "p. N on a phone switches to Paper");
    await ctx.close();
  }
  // a tablet in Split: the panel is narrow, and the three tabs are all there to be seen (the row scrolls rather than cut the last one off)
  {
    const { ctx, page } = await openReader(desk(834, 1112));
    const fits = await page.locator(".dw-sidetabs").evaluate((row) => { const r = row.getBoundingClientRect(); return [...row.querySelectorAll("[role=tab]")].map((t) => t.getBoundingClientRect()).every((b) => b.left >= r.left - 1 && b.right <= r.right + 1); });
    ok(fits, "a tablet (834 px) in Split: Notes, Highlights and References are all in sight");
    await ctx.close();
  }

  /* ================================================================ 6. axe on the Notes tab, every block kind, three themes, two widths */
  console.log("6. axe");
  for (const vp of [desk(1280, 800), phone(390, 844)]) {
    const { ctx, page } = await openReader(vp);
    if (vp.isMobile) {
      await page.getByRole("radio", { name: "Notes" }).click();
      await sleep(400);
    }
    await page.locator(".nb-bar").waitFor({ timeout: 10000 });
    await pageTab(page, "Notes").click();
    await page.locator(".nb-quote").first().waitFor();
    for (const theme of ["light", "dark", "read"]) {
      await setTheme(page, theme, 350);
      await axe(page, `Notes tab, ${theme}, ${vp.viewport.width}`);
    }
    await page.locator(".nb-tools").getByRole("button", { name: "Quote" }).click();
    await page.getByRole("dialog", { name: "Insert a quote of a highlight" }).waitFor();
    // the pop-over fades in (0.14 s): axe reads colours, so it waits for the fade to end
    await untilInPage(page, () => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity), undefined, 5000);
    // a pop-over inside the scrolling toolbar would be clipped by it and still count as visible to Playwright: the point at its middle has to be the picker's own
    ok(await page.getByRole("dialog", { name: "Insert a quote of a highlight" }).evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 60))); }), `the quote picker is drawn over the notes, not cut off by the toolbar (${vp.viewport.width})`);
    // the picker itself: the notes behind it were checked just above, closed (axe takes a block button it covers in part to be too small, though a press there only closes it)
    await axe(page, `the quote picker, ${vp.viewport.width}`, ".nb-pop[role=dialog]");
    await page.keyboard.press("Escape");
    ok(await noSideways(page), `no sideways scroll (${vp.viewport.width})`);
    await ctx.close();
  }

  /* ================================================================ 7. phase 2.5 (21.4): full width, scrollbars, chips, Capture, Sketch, PDF and Word */
  console.log("7. phase 2.5: Capture, Sketch, Export");
  {
    const { ctx, page } = await openReader(desk(1440, 900));
    await page.getByRole("radio", { name: "Notes" }).click();
    await page.locator(".nb-bar").waitFor({ timeout: 10000 });
    await sleep(400);
    const fit = await page.evaluate(() => {
      const panel = document.getElementById("dw-panel-side").getBoundingClientRect();
      const sheet = document.querySelector("#desk-tabpanel-notes .nb-sheet").getBoundingClientRect();
      return { left: sheet.left - panel.left, right: panel.right - sheet.right };
    });
    ok(fit.left <= 40 && fit.right <= 40, `the Notes view at 1440 px: the page fills the panel (${Math.round(fit.left)} px and ${Math.round(fit.right)} px at its sides)`);
    // Chromium takes the ::-webkit-scrollbar rules of styles/base.css (no arrow buttons); Firefox would take scrollbar-width: thin
    ok((await page.locator(".nb-scroll").evaluate((el) => getComputedStyle(el, "::-webkit-scrollbar").width)) === "10px", "thin scrollbars in our tokens (10 px, no arrow buttons)");
    await page.getByRole("tab", { name: /^Highlights/ }).click();
    const pad = await page.locator(".hl-filter").evaluate((el) => { const cs = getComputedStyle(el); return [cs.paddingTop, cs.paddingBottom, cs.paddingLeft, cs.paddingRight].join(" "); });
    ok(pad === "10px 10px 12px 12px", `the chip row keeps 10 px above and below and 12 px at its sides (${pad})`);
    await page.getByRole("tab", { name: "Notes", exact: true }).first().click();
    await pageTab(page, "Notes").click();
    await page.locator(".nb-bar").waitFor();

    // Capture from the Notes view: Split first, then a frame dragged on page 1
    const tools = page.getByRole("toolbar", { name: "Format" });
    const capturesBefore = await page.locator(".nb-capture").count();
    await tools.getByRole("button", { name: "Capture" }).click();
    await until(async () => (await page.locator(".desk").getAttribute("data-view")) === "split", { ms: 6000, what: "Split" });
    const layer = page.locator('[data-page="1"] .desk-capture');
    await layer.waitFor({ timeout: 10000 });
    ok((await page.getByRole("radio", { name: "Capture" }).getAttribute("aria-checked")) === "true", "Capture from the Notes view: the paper comes into sight (Split) with the Capture tool in hand");
    const lb = await layer.boundingBox();
    await page.mouse.move(lb.x + lb.width * 0.1, lb.y + lb.height * 0.05);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(lb.x + lb.width * (0.1 + i * 0.12), lb.y + lb.height * (0.05 + i * 0.03));
    await page.mouse.up();
    await page.locator(".nb-capture").nth(capturesBefore).waitFor({ timeout: 10000 });
    await until(async () => (await page.locator(".nb-capture").nth(capturesBefore).getAttribute("data-state")) === "ok", { ms: 10000, what: "the capture to be drawn" });
    ok((await page.locator(".desk-capture").count()) === 0, "a dragged frame becomes a capture block, drawn from the paper, and the tool is put down");
    const cap = page.locator(".nb-capture").nth(capturesBefore);
    await cap.locator(".nb-caption").fill("Figure one");
    await cap.getByRole("radio", { name: "Full width" }).click();
    await saved(page);
    let srv = await pagesOnServer();
    const stored = srv.flatMap((p) => p.blocks).find((b) => b.kind === "capture");
    ok(!!stored && stored.caption === "Figure one" && stored.size === "full" && stored.page === 1 && stored.w > 0.3 && stored.h > 0.1 && !("png" in stored), `the capture is kept as a place with its caption and size, no picture (${JSON.stringify(stored)})`);
    // Capture by keyboard: Enter places a frame, the arrows move it, Shift and the arrows resize it, Enter captures
    await tools.getByRole("button", { name: "Capture" }).click();
    await layer.waitFor();
    await layer.focus();
    await page.keyboard.press("Enter");
    await page.locator('[data-page="1"] .desk-capture-frame').waitFor({ timeout: 4000 });
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Enter");
    await until(async () => (await page.locator(".nb-capture").count()) === capturesBefore + 2, { ms: 8000, what: "the second capture" });
    ok(true, "Capture by keyboard: Enter, the arrows, Shift and the arrows, Enter");

    // a sketch (phase 2.5; since ink on the pages, 25, Draw draws on the page and makes no sketch: an old one is kept, drawn and edited as before): one made as an older page had it
    await saved(page);
    const withSketch = (await pagesOnServer()).find((p) => p.blocks.some((b) => b.kind === "capture"));
    await api.put(`${BASE}/api/v1/documents/${docId}/notebook/pages/${withSketch.id}`, { headers: { Origin: BASE, "Content-Type": "application/json" }, data: { rev: withSketch.rev, blocks: [...withSketch.blocks, { id: "sk1", kind: "sketch", height: 240, strokes: [] }] } });
    await page.reload({ waitUntil: "networkidle" });
    const area = page.locator(".nb-sketch-area").last();
    await area.waitFor({ timeout: 15000 });
    await area.scrollIntoViewIfNeeded();
    const ab = await area.boundingBox();
    await page.mouse.move(ab.x + 30, ab.y + 40);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(ab.x + 30 + i * 20, ab.y + 40 + Math.sin(i / 2) * 25);
    await page.mouse.up();
    ok((await area.locator("svg path").count()) === 1, "a stroke drawn in an old sketch");
    await saved(page);
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".nb-sketch-area svg path").first().waitFor({ timeout: 15000 });
    srv = await pagesOnServer();
    const sk = srv.flatMap((p) => p.blocks).find((b) => b.kind === "sketch");
    ok(!!sk && sk.strokes.length === 1 && sk.strokes[0].tool === "pen" && sk.strokes[0].pts.length >= 30, "the sketch is kept, and drawn again after a reload");

    // a picture: Image, a file chosen, made smaller in the browser and kept under the paper; served to its owner
    const { deflateSync } = await import("node:zlib");
    const pngOf = (w, h) => {
      const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
      const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
      const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
      const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
      const rows = []; for (let y = 0; y < h; y++) { rows.push(0); for (let x = 0; x < w; x++) rows.push((x * 4) & 255, (y * 4) & 255, 160); }
      return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", Buffer.alloc(0))]);
    };
    await page.locator('input[type="file"][accept^="image/"]').setInputFiles({ name: "diagram.png", mimeType: "image/png", buffer: pngOf(64, 48) });
    const pic = page.locator(".nb-image img").last();
    await pic.waitFor({ timeout: 15000 });
    await until(() => pic.evaluate((el) => el.complete && el.naturalWidth > 0), { ms: 10000, what: "the picture to show" });
    await page.locator(".nb-image .nb-caption").last().fill("A test diagram");
    await saved(page);
    srv = await pagesOnServer();
    const imgBlock = srv.flatMap((p) => p.blocks).find((b) => b.kind === "image");
    ok(!!imgBlock && imgBlock.w === 64 && imgBlock.h === 48 && imgBlock.type === "image/png" && imgBlock.alt === "A test diagram", `Image: the picture is kept under the paper and shown, with its words (${JSON.stringify(imgBlock)})`);
    // a picture is resized (20 Nov): the handle at its corner with the arrows (5 %, Shift 20 %), by dragging it, and S, M, Full; the shape is kept and the width is kept as a share of the page
    const handle = page.getByRole("slider", { name: "Width of the picture" }).last();
    await handle.focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    ok((await handle.getAttribute("aria-valuenow")) === "70" && (await handle.getAttribute("aria-valuetext")) === "70% of the page's width", "← twice and Shift+← make it 70 % of the page's width");
    const ratio = await pic.evaluate((el) => el.getBoundingClientRect().width / el.getBoundingClientRect().height);
    ok(Math.abs(ratio - 64 / 48) < 0.05, `its shape is kept (${ratio.toFixed(2)})`);
    const hb = await handle.boundingBox();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    for (let k = 1; k <= 6; k++) await page.mouse.move(hb.x + hb.width / 2 - k * 20, hb.y + hb.height / 2);
    await page.mouse.up();
    const dragged = Number(await handle.getAttribute("aria-valuenow"));
    ok(dragged < 70 && dragged >= 20, `dragging the corner makes it narrower (${dragged} %)`);
    await saved(page);
    const wSrv = (await pagesOnServer()).flatMap((p) => p.blocks).find((b) => b.id === imgBlock.id)?.width;
    ok(Math.abs(wSrv * 100 - dragged) < 1.5, `the width is kept on the server as a share of the page (${wSrv})`);
    await shot(page, "image-resized");
    await page.locator(".nb-image").last().getByRole("radio", { name: "Small" }).click();
    ok((await handle.getAttribute("aria-valuenow")) === "33", "S makes it a third of the page");
    await page.locator(".nb-image").last().getByRole("radio", { name: "Full width" }).click();
    ok((await handle.getAttribute("aria-valuenow")) === "100", "Full makes it as wide as the page");
    await page.locator(".nb-image").last().getByRole("radio", { name: "Medium" }).click();
    await saved(page);
    const other = await browser.newContext();
    ok((await other.request.get(`${BASE}/api/v1/documents/${docId}/notebook/images/${imgBlock.id}`)).status() === 401, "a picture of the notes is not served to anyone not signed in as its owner");
    await other.close();
    // Export: PDF and Word of all pages, with the captures, the sketch and the picture
    const exportAs = async (what) => {
      await page.locator(".nb-export").click();
      const m = page.getByRole("menu", { name: "Download" });
      await m.getByRole("menuitemradio", { name: "All pages" }).click();
      const dl = page.waitForEvent("download", { timeout: 30000 });
      await m.getByRole("menuitem", { name: what, exact: true }).click();
      const file = await dl;
      return { name: file.suggestedFilename(), bytes: new Uint8Array(readFileSync(await file.path())) };
    };
    const { PDFDocument, PDFName, PDFRawStream } = await import("@cantoo/pdf-lib");
    const pdfOut = await exportAs("PDF");
    const pdfDoc = await PDFDocument.load(pdfOut.bytes);
    const images = pdfDoc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")).length;
    ok(/^notes-.+-\d{4}-\d\d-\d\d\.pdf$/.test(pdfOut.name) && pdfDoc.getPageCount() >= 1 && images >= 4, `Export ▾ PDF: a PDF with the two captures, the sketch and the picture (${pdfOut.name}, ${pdfDoc.getPageCount()} pages, ${images} pictures)`);
    // each page on its paper (21 Nov): Results is on Graph paper, so its sheet has the graph's lines behind the text (35 across and 24 down, as vector lines); Notes is plain, on a sheet of its own
    {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const pj = await pdfjs.getDocument({ data: pdfOut.bytes.slice(), useSystemFonts: false, disableFontFace: true }).promise;
      const strokes = async (n) => {
        const ops = await (await pj.getPage(n)).getOperatorList();
        return ops.fnArray.filter((f) => f === pdfjs.OPS.constructPath).length;
      };
      const firstWords = async (n) => (await (await pj.getPage(n)).getTextContent()).items.map((t) => t.str).join(" ");
      let notesAt = 0;
      for (let n = 1; n <= pj.numPages; n++) if ((await firstWords(n)).trimStart().startsWith("Notes")) notesAt = notesAt || n;
      const graph = await strokes(1);
      const plain = notesAt ? await strokes(notesAt) : -1;
      ok((await firstWords(1)).includes("Results") && graph >= 59 && notesAt > 1 && plain < 59, `Export ▾ PDF: the Graph page's sheet has its graph lines (${graph} paths), the plain page starts a sheet of its own without them (page ${notesAt}, ${plain} paths)`);
      if (process.env.STYLE_SHOTS) writeFileSync(`${process.env.STYLE_SHOTS}/notes-graph.pdf`, pdfOut.bytes);
    }
    const { unzipSync, strFromU8 } = await import("fflate");
    const docxOut = await exportAs("Word (.docx)");
    const parts = unzipSync(docxOut.bytes);
    const media = Object.keys(parts).filter((k) => k.startsWith("word/media/"));
    const xml = strFromU8(parts["word/document.xml"]);
    ok(/\.docx$/.test(docxOut.name) && media.length >= 4 && xml.includes("Figure one") && xml.includes("A test diagram") && xml.includes("Results"), `Export ▾ Word: a .docx with the pictures and the captions (${media.length} pictures)`);
    {
      const heads = [...xml.matchAll(/<w:headerReference w:type="default" r:id="(rIdH\d)"\/>/g)].map((m) => m[1]);
      const rels = strFromU8(parts["word/_rels/document.xml.rels"]);
      const paperHeader = Object.keys(parts).find((k) => /^word\/header\d\.xml$/.test(k) && strFromU8(parts[k]).includes('behindDoc="1"'));
      const png = parts["word/media/paper-grid.png"];
      ok(heads.length >= 2 && heads[0] !== heads[1] && !!paperHeader && rels.includes(`Target="${paperHeader.slice(5)}"`) && png?.length > 1000 && strFromU8(parts[paperHeader]).includes('descr="Graph paper"'), `Export ▾ Word: a section a page, the Graph page's header holds its paper behind the text (${heads.join(", ")}; ${png?.length} bytes), the plain page's an empty one`);
      if (process.env.STYLE_SHOTS) writeFileSync(`${process.env.STYLE_SHOTS}/notes-graph.docx`, docxOut.bytes);
    }

    // axe with a capture and a sketch on the page, in the three themes
    // the export's toasts go first (one still fading in while the theme changes would be read half way)
    await page.locator(".desk-toast").first().waitFor({ state: "detached", timeout: 12000 }).catch(() => {});
    for (const theme of ["light", "dark", "read"]) {
      await setTheme(page, theme, 350);
      await axe(page, `Notes with a capture and a sketch, ${theme}, 1440`);
    }
    ok(await noSideways(page), "no sideways scroll (1440, with a capture and a sketch)");
    await ctx.close();
  }
  // Capture on a phone: from the Notes view to Paper, and back to the notes with the capture
  {
    const { ctx, page } = await openReader(phone(390, 844));
    await page.getByRole("radio", { name: "Notes" }).click();
    await page.locator(".nb-bar").waitFor({ timeout: 10000 });
    const before = await page.locator(".nb-capture").count();
    await page.getByRole("toolbar", { name: "Format" }).getByRole("button", { name: "Capture" }).click();
    await until(async () => (await page.locator(".desk").getAttribute("data-view")) === "paper", { ms: 6000, what: "the Paper view" });
    const layer = page.locator('[data-page="1"] .desk-capture');
    await layer.waitFor({ timeout: 10000 });
    await layer.scrollIntoViewIfNeeded();
    const lb = await layer.boundingBox();
    await page.mouse.move(lb.x + 20, lb.y + 30);
    await page.mouse.down();
    for (let i = 1; i <= 5; i++) await page.mouse.move(lb.x + 20 + i * 40, lb.y + 30 + i * 15);
    await page.mouse.up();
    await until(async () => (await page.locator(".desk").getAttribute("data-view")) === "notes", { ms: 8000, what: "the Notes view again" });
    await until(async () => (await page.locator(".nb-capture").count()) === before + 1, { ms: 8000, what: "the phone's capture" });
    ok(true, "Capture on a phone: Paper to take it, then back to the notes with it");
    ok(await noSideways(page), "no sideways scroll on a phone with captures and a sketch");
    await ctx.close();
  }

  }
  /* ================================================================ 8. ink on the pages (docs/design/paper-reader.md, 25) */
  console.log("8. ink on the pages: draw on the text, anchored to a word");
  {
    const INK_SHOTS = process.env.INK_SHOTS ?? null;
    const inkShot = async (p, name) => {
      if (INK_SHOTS) await p.screenshot({ path: join(INK_SHOTS, `${name}.png`) });
    };
    if (INK_SHOTS) mkdirSync(INK_SHOTS, { recursive: true });
    const PARA = "Field teams screened adults in rural clinics. The baseline sensitivity was strong in every district we visited, and the follow up was long enough to see a change in the referral rate over two years of the programme.";
    const put = await api.put(`${BASE}/api/v1/documents/${docId}/notebook/pages/inkp`, {
      headers: { Origin: BASE, "Content-Type": "application/json" },
      data: { title: "Ink page", position: 1000, blocks: [{ id: "it1", kind: "text", md: "## Methods" }, { id: "it2", kind: "text", md: PARA }, { id: "iq1", kind: "quote", noteId: null, page: 1, quote: "screened 214 adults", color: "yellow" }] },
    });
    ok(put.status() === 201, `a page to draw on (${put.status()})`);
    const inkOnServer = async () => (await (await api.get(`${BASE}/api/v1/documents/${docId}/notebook`)).json()).ink.find((x) => x.pageId === "inkp")?.strokes ?? [];
    const { ctx, page } = await openReader(desk(1280, 900));
    await page.getByRole("radio", { name: "Notes" }).click();
    await page.locator(".nb-bar").waitFor({ timeout: 10000 });
    await pageTab(page, "Ink page").click();
    await page.locator('[data-block="it2"] .nb-text').waitFor();
    /** The client box of a word of a block, and of the page's strokes (their union). */
    const wordBox = (word, block = "it2") =>
      page.evaluate(
        ([w, b]) => {
          const el = document.querySelector(`.nb [data-block="${b}"] [data-ink-text]`);
          const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            const i = n.data.indexOf(w);
            if (i < 0) continue;
            const r = document.createRange();
            r.setStart(n, i);
            r.setEnd(n, i + w.length);
            const x = r.getBoundingClientRect();
            return { x: x.left, y: x.top, w: x.width, h: x.height, cx: x.left + x.width / 2, cy: x.top + x.height / 2 };
          }
          return null;
        },
        [word, block],
      );
    const inkBox = (n = 0) =>
      page.evaluate((k) => {
        const p = document.querySelectorAll(".nb .nb-inksvg path:not([d=''])")[k];
        if (!p) return null;
        const x = p.getBoundingClientRect();
        return { x: x.left, y: x.top, w: x.width, h: x.height, cx: x.left + x.width / 2, cy: x.top + x.height / 2 };
      }, n);
    const strokesShown = () => page.locator(".nb .nb-inksvg path:not([d=''])").count();
    const around = async (b, pad = 10) => {
      await page.mouse.move(b.cx + b.w / 2 + pad, b.cy);
      await page.mouse.down();
      for (let i = 1; i <= 28; i++) {
        const t = (i / 28) * Math.PI * 2;
        await page.mouse.move(b.cx + Math.cos(t) * (b.w / 2 + pad), b.cy + Math.sin(t) * (b.h / 2 + pad / 2));
      }
      await page.mouse.up();
    };
    const inside = (c, b, tol = 6) => c && b && c.cx >= b.x - tol && c.cx <= b.x + b.w + tol && c.cy >= b.y - tol && c.cy <= b.y + b.h + tol;

    // Draw is a toggle: the format row gives way to the ink row, one row, whose first button is Draw, pressed, with the focus
    const draw = page.getByRole("toolbar", { name: "Format" }).getByRole("button", { name: "Draw" });
    ok((await draw.getAttribute("aria-pressed")) === "false", "Draw is a toggle button (aria-pressed false)");
    const rowH = await page.locator(".nb-toolrow").evaluate((el) => el.getBoundingClientRect().height);
    const textTop = await page.locator('[data-block="it2"]').evaluate((el) => el.getBoundingClientRect().top);
    await draw.click();
    const row = page.getByRole("toolbar", { name: "Draw on this page" });
    await row.waitFor({ timeout: 10000 });
    ok((await page.getByRole("toolbar", { name: "Format" }).count()) === 0, "in Draw mode the ink row takes the format row's place");
    ok((await row.getByRole("button", { name: "Draw" }).getAttribute("aria-pressed")) === "true" && (await page.evaluate(() => document.activeElement?.hasAttribute("data-ink-toggle"))), "its Draw is pressed and has the focus");
    const names = await row.getByRole("radio").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    ok(["Pen", "Highlighter", "Eraser", "Black", "Blue", "Fine", "Medium", "Thick", "Very thick"].every((n) => names.includes(n)), `the paper's tools, colours and sizes (${names.join(", ")})`);
    ok((await row.getByRole("switch", { name: "Draw with a finger" }).getAttribute("aria-checked")) === "false" && (await row.getByRole("button", { name: "Insert space" }).count()) === 1 && (await row.getByRole("button", { name: "Done" }).count()) === 1, "Finger (off), Insert space and Done");
    const rowH2 = await page.locator(".nb-toolrow").evaluate((el) => el.getBoundingClientRect().height);
    const textTop2 = await page.locator('[data-block="it2"]').evaluate((el) => el.getBoundingClientRect().top);
    ok(Math.abs(rowH2 - rowH) <= 1 && Math.abs(textTop2 - textTop) <= 1, `no layout shift: the row keeps its height (${rowH} to ${rowH2} px) and the text its place`);
    ok((await page.locator(".nb[data-drawing] .nb-inkpill").innerText()).includes("Esc to type"), "a pill says Drawing · Esc to type");

    // a circle round "baseline": attached to that word (the centre of the stroke's box), saved in a row of its own
    const word = await wordBox("baseline");
    await around(word);
    ok((await strokesShown()) === 1, "a stroke drawn on the text");
    await until(async () => (await inkOnServer()).length === 1, { ms: 10000, what: "the stroke on the server" });
    let srvInk = await inkOnServer();
    const at = PARA.indexOf("baseline");
    ok(srvInk[0].a.k === "text" && srvInk[0].a.b === "it2" && srvInk[0].a.at >= at && srvInk[0].a.at < at + 8 && srvInk[0].tool === "pen" && srvInk[0].pts.every(Number.isInteger), `it is attached to a character of "baseline" (${JSON.stringify(srvInk[0].a)}), points as integers`);
    ok((await pagesOnServer()).find((p) => p.id === "inkp").blocks.length === 3, "the page's blocks are not touched by drawing on them");
    await inkShot(page, "ink-desktop-light-drawing");

    // the highlighter over a word, then Esc: back to typing, the focus on Draw
    await page.keyboard.press("h");
    ok((await row.getByRole("radio", { name: "Highlighter" }).getAttribute("aria-checked")) === "true", "H takes the highlighter");
    const w2 = await wordBox("referral");
    await page.mouse.move(w2.x - 2, w2.cy);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(w2.x - 2 + ((w2.w + 4) * i) / 10, w2.cy);
    await page.mouse.up();
    ok((await strokesShown()) === 2 && (await page.locator(".nb .nb-inksvg .nbi-hl").count()) >= 1, "a highlighter stroke over another word");
    // it lies where it was drawn: from 2 px before the word to 2 px after it (its ends are flat), not a letter to one side
    const hlBox = await page.locator(".nb .nb-inksvg path.nbi-hl:not([d=''])").first().evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right }; });
    ok(Math.abs(hlBox.l - (w2.x - 2)) <= 1.5 && Math.abs(hlBox.r - (w2.x + w2.w + 2)) <= 1.5, `the highlight starts and ends where it was drawn (${hlBox.l.toFixed(1)} to ${hlBox.r.toFixed(1)}; drawn ${(w2.x - 2).toFixed(1)} to ${(w2.x + w2.w + 2).toFixed(1)})`);
    await page.keyboard.press("Escape");
    await page.getByRole("toolbar", { name: "Format" }).waitFor();
    ok((await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) === "Draw" && (await page.locator(".nb[data-drawing]").count()) === 0, "Esc leaves Draw mode, and the focus is on Draw again");
    ok((await strokesShown()) === 2 && (await page.locator(".nb-inksvg").evaluate((el) => getComputedStyle(el).pointerEvents)) === "none", "out of Draw mode the ink is shown and takes no pointer");
    await until(async () => (await inkOnServer()).length === 2, { ms: 10000, what: "two strokes on the server" });

    // a reload keeps it, and draws it round the same word
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".nb-bar").waitFor({ timeout: 15000 });
    await pageTab(page, "Ink page").click();
    await until(async () => (await strokesShown()) === 2, { ms: 10000, what: "the ink after a reload" });
    ok(inside(await inkBox(0), await wordBox("baseline")), "after a reload the circle is round the same word");

    // the text above it is edited: the circle moves with its word
    await page.locator('[data-block="it2"] .nb-text').click();
    const field = page.locator('[data-block="it2"] textarea');
    await field.waitFor();
    ok((await page.locator(".nb .nb-inksvg path[opacity='0.25']").count()) >= 1, "while the block is open for typing its ink waits, faded, at its last place");
    await field.press("Control+Home");
    await page.keyboard.type("Before anything else, a long new opening sentence was written here to push the words along the lines. ");
    await page.keyboard.press("Escape");
    await sleep(400);
    ok(inside(await inkBox(0), await wordBox("baseline")), "a sentence typed before it: the circle is still round its word");
    await until(async () => (await inkOnServer())[0]?.a.at > at + 50, { ms: 10000, what: "the anchor moved through the edit" });
    ok(true, "the anchor's offset is carried through the edit on the server too");

    // the width changes (Split): the text reflows and the circle follows its word
    await page.getByRole("radio", { name: "Split" }).click();
    await until(async () => (await page.locator(".desk").getAttribute("data-view")) === "split", { ms: 6000, what: "Split" });
    await sleep(500);
    ok(inside(await inkBox(0), await wordBox("baseline")), "in Split (narrower, the lines break elsewhere) the circle is still round its word");
    await page.getByRole("radio", { name: "Notes" }).click();
    await sleep(400);

    // the eraser removes whole strokes, with Undo and Redo; D enters Draw mode from the page
    await page.locator('[data-block="it2"] .nb-text').focus();
    await page.keyboard.press("d");
    await row.waitFor();
    ok(true, "D (with the focus on the page) enters Draw mode");
    await page.keyboard.press("e");
    const hb = await inkBox(0);
    await page.mouse.move(hb.x - 6, hb.cy);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(hb.x - 6 + ((hb.w + 12) * i) / 12, hb.cy);
    await page.mouse.up();
    ok((await strokesShown()) === 1, "the eraser takes a whole stroke away");
    await page.keyboard.press("Control+z");
    ok((await strokesShown()) === 2, "Ctrl+Z brings it back");
    await page.keyboard.press("Control+Shift+z");
    ok((await strokesShown()) === 1, "Ctrl+Shift+Z erases it again");
    await row.getByRole("button", { name: "Undo" }).click();
    ok((await strokesShown()) === 2, "and the Undo button brings it back");

    // below the last block: a space is made there, which holds the drawing
    await page.keyboard.press("p");
    const roomBox = await page.locator(".nb-room").boundingBox();
    await page.mouse.move(roomBox.x + 60, roomBox.y + 40);
    await page.mouse.down();
    for (let i = 1; i <= 16; i++) await page.mouse.move(roomBox.x + 60 + i * 12, roomBox.y + 40 + Math.sin(i / 3) * 30);
    await page.mouse.up();
    await page.locator('.nb-block[data-kind="space"]').waitFor({ timeout: 5000 });
    ok((await strokesShown()) === 3 && (await page.getByRole("img", { name: /^A drawing, 1 stroke$/ }).count()) === 1, "a stroke below the last block makes a space there, named for a screen reader");
    await inkShot(page, "ink-desktop-light-space");
    await row.getByRole("button", { name: "Done" }).click();
    await until(async () => (await inkOnServer()).length === 3 && (await pagesOnServer()).find((p) => p.id === "inkp").blocks.some((b) => b.kind === "space"), { ms: 10000, what: "the space and its stroke on the server" });
    srvInk = await inkOnServer();
    const space = (await pagesOnServer()).find((p) => p.id === "inkp").blocks.find((b) => b.kind === "space");
    ok(srvInk.some((s) => s.a.k === "box" && s.a.b === space.id) && space.h >= 300, `the stroke is attached to the space's box, the space kept (h ${space.h})`);

    // a block deleted takes its ink with it; Undo brings both back
    await page.locator('[data-block="it2"]').hover();
    await page.getByRole("button", { name: "Actions of block 2" }).click();
    ok((await page.getByRole("menuitem", { name: "Remove drawing on this block" }).count()) === 1, "a block with ink has Remove drawing on this block in its menu");
    await page.getByRole("menuitem", { name: "Delete block" }).click();
    ok((await strokesShown()) === 1, "Delete block: its two strokes go with it");
    await page.locator(".desk-toast").getByRole("button", { name: "Undo" }).first().click();
    await until(async () => (await strokesShown()) === 3, { ms: 5000, what: "the strokes back" });
    ok(inside(await inkBox(0), await wordBox("baseline")), "Undo brings the block back, and its circle round its word");
    await until(async () => (await inkOnServer()).length === 3, { ms: 10000, what: "three strokes again on the server" });

    // the block's accessible description says it has a drawing
    ok((await page.locator('[data-block="it2"] .sr-only').innerText()).includes("Has a drawing, 2 strokes"), "a block with ink says so to a screen reader");
    // Show drawings (More) hides all ink, for reading the text alone
    await page.getByRole("button", { name: "More formatting and paper" }).click();
    await page.getByRole("button", { name: "Show drawings" }).click();
    ok((await strokesShown()) === 0, "Show drawings off hides the ink");
    await page.getByRole("button", { name: "Show drawings" }).click();
    ok((await strokesShown()) === 3, "and on shows it again");
    await page.getByRole("button", { name: "More formatting and paper" }).click();

    // exports: the PDF draws the ink as vectors over real text (no picture), round the same word; Word anchors a picture to each paragraph, in Arial; Markdown says what was drawn
    const exportOne = async (what) => {
      await page.locator(".nb-export").click();
      const m = page.getByRole("menu", { name: "Download" });
      await m.getByRole("menuitemradio", { name: "This page" }).click();
      const dl = page.waitForEvent("download", { timeout: 30000 });
      await m.getByRole("menuitem", { name: what, exact: true }).click();
      const file = await dl;
      return { name: file.suggestedFilename(), bytes: new Uint8Array(readFileSync(await file.path())) };
    };
    const pdfOut = await exportOne("PDF");
    if (INK_SHOTS) (await import("node:fs")).writeFileSync(join(INK_SHOTS, "ink-page.pdf"), pdfOut.bytes);
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const pdfDoc = await pdfjs.getDocument({ data: pdfOut.bytes.slice(), useSystemFonts: false, disableFontFace: true }).promise;
    const pg = await pdfDoc.getPage(1);
    const text = (await pg.getTextContent()).items;
    const words = text.map((t) => t.str).join("");
    const base = text.find((t) => t.str.includes("baseline"));
    const ops = await pg.getOperatorList();
    const OPS = pdfjs.OPS;
    const paths = ops.fnArray.filter((f) => f === OPS.constructPath).length;
    const images = ops.fnArray.filter((f) => f === OPS.paintImageXObject).length;
    ok(words.includes("baseline") && words.includes("referral") && paths >= 3 && images === 0, `PDF: the text is real text, the ink is ${paths} vector paths and no picture`);
    // the circle against the word's place: of the paths pdf.js gives (each with its box, minMax, in the page's units), one wider than the word has its middle on the word
    if (base) {
      const tx = base.transform[4], ty = base.transform[5];
      const charW = base.width / Math.max(1, base.str.length);
      const wx0 = tx + base.str.indexOf("baseline") * charW, wx1 = wx0 + 8 * charW;
      const boxes = ops.fnArray.flatMap((f, i) => (f === OPS.constructPath ? [Array.from(ops.argsArray[i].at(-1) ?? [])] : [])).filter((b) => b.length === 4);
      // drawSvgPath's paths are kept in SVG units (y down from the page's top), so the line's middle is the page's height less its y
      const midDown = pg.view[3] - (ty + 3.5);
      const round = boxes.find(([x0, y0, x1, y1]) => x1 - x0 >= wx1 - wx0 && (x0 + x1) / 2 > wx0 - 8 && (x0 + x1) / 2 < wx1 + 8 && Math.abs((y0 + y1) / 2 - midDown) < 8);
      ok(!!round, `PDF: a stroke is round "baseline" (the word ${wx0.toFixed(0)} to ${wx1.toFixed(0)} on the line at ${ty.toFixed(0)}; ${round ? `the stroke's box ${round.map((v) => v.toFixed(0)).join(", ")}` : `boxes: ${boxes.slice(0, 6).map((b) => b.map((v) => v.toFixed(0)).join(",")).join(" | ")}`})`);
    } else ok(false, "PDF: the word is found");
    const { unzipSync, strFromU8 } = await import("fflate");
    const docxOut = await exportOne("Word (.docx)");
    if (INK_SHOTS) (await import("node:fs")).writeFileSync(join(INK_SHOTS, "ink-page.docx"), docxOut.bytes);
    const parts = unzipSync(docxOut.bytes);
    const xml = strFromU8(parts["word/document.xml"]);
    const styles = strFromU8(parts["word/styles.xml"]);
    const anchor = xml.match(/<wp:anchor [^>]*>([\s\S]*?)<\/wp:anchor>/);
    const order = anchor ? [...anchor[1].matchAll(/<wp:(\w+)/g)].map((m) => m[1]).filter((n) => ["simplePos", "positionH", "positionV", "extent", "effectExtent", "wrapNone", "docPr", "cNvGraphicFramePr"].includes(n)) : [];
    ok(
      !!anchor && /behindDoc="0"/.test(anchor[0]) && /relativeFrom="paragraph"/.test(anchor[0]) && /relativeFrom="column"/.test(anchor[0]) && JSON.stringify(order) === JSON.stringify(["simplePos", "positionH", "positionV", "extent", "effectExtent", "wrapNone", "docPr", "cNvGraphicFramePr"]),
      `Word: the ink is a picture anchored to its paragraph, in front of the text, no wrapping, in the schema's order (${order.join(", ")})`,
    );
    ok(styles.includes('w:ascii="Arial"') && /w:lineRule="exact"/.test(xml) && Object.keys(parts).some((k) => /^word\/media\/ink\d+\.png$/.test(k)), "Word: a page with ink is in Arial with exact lines, and its ink pictures are in the file");
    await page.locator(".nb-export").click();
    const m = page.getByRole("menu", { name: "Download" });
    await m.getByRole("menuitemradio", { name: "This page" }).click();
    const dlMd = page.waitForEvent("download", { timeout: 30000 });
    await m.getByRole("menuitem", { name: "Markdown", exact: true }).click();
    const md = readFileSync(await (await dlMd).path(), "utf8");
    ok(md.includes("*(Drawn on: 2 strokes)*") && md.includes("*(A drawing: 1 stroke)*"), "Markdown: a line after a block drawn on, and after a drawing");

    // axe with ink on the page and in Draw mode, in the three themes, and pictures of each
    await page.locator(".desk-toast").first().waitFor({ state: "detached", timeout: 12000 }).catch(() => {});
    for (const theme of ["light", "dark", "read"]) {
      await setTheme(page, theme, 350);
      await axe(page, `Notes with ink, ${theme}, 1280`);
      await inkShot(page, `ink-desktop-${theme}`);
      await page.getByRole("toolbar", { name: "Format" }).getByRole("button", { name: "Draw" }).click();
      await row.waitFor();
      await axe(page, `Draw mode, ${theme}, 1280`);
      await inkShot(page, `ink-desktop-${theme}-drawmode`);
      await page.keyboard.press("Escape");
      await page.getByRole("toolbar", { name: "Format" }).waitFor();
    }
    await setTheme(page, "light", 200);
    ok(await noSideways(page), "no sideways scroll (1280, with ink)");

    // an old sketch is kept and drawn as before; Turn into page drawing makes it a space with the same strokes
    const pg2 = (await pagesOnServer()).find((p) => p.id === "inkp");
    const sketch = { id: "oldsk", kind: "sketch", height: 200, strokes: [{ id: "k1", tool: "pen", color: "blue", w: 0.0034, pts: [0.1, 0.1, 0.5, 0.3, 0.2, 0.5, 0.5, 0.1, 0.5] }] };
    await api.put(`${BASE}/api/v1/documents/${docId}/notebook/pages/inkp`, { headers: { Origin: BASE, "Content-Type": "application/json" }, data: { rev: pg2.rev, blocks: [...pg2.blocks, sketch] } });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".nb-bar").waitFor({ timeout: 15000 });
    await pageTab(page, "Ink page").click();
    const area = page.locator('[data-block="oldsk"] .nb-sketch-area');
    await area.locator("svg path").first().waitFor({ timeout: 10000 });
    ok(true, "an old sketch is still drawn (existing data)");
    const before = await area.locator("svg path").first().boundingBox();
    await page.locator('[data-block="oldsk"]').hover();
    await page.locator('[data-block="oldsk"] .nb-blockmenu button').click();
    await page.getByRole("menuitem", { name: "Turn into page drawing" }).click();
    await page.locator('[data-block="oldsk"][data-kind="space"]').waitFor({ timeout: 8000 });
    await sleep(300);
    const after = await page.evaluate(() => {
      const b = document.querySelector('.nb [data-block="oldsk"] [data-ink-body]').getBoundingClientRect();
      const ps = [...document.querySelectorAll(".nb .nb-inksvg path.nbi-pen")].map((p) => p.getBoundingClientRect()).filter((r) => r.top >= b.top - 2 && r.bottom <= b.bottom + 40);
      return ps[0] ? { w: ps[0].width, h: ps[0].height } : null;
    });
    ok(after && Math.abs(after.w - before.width) <= 2 && Math.abs(after.h - before.height) <= 2, `Turn into page drawing: a space with the same stroke, the same size (${before.width.toFixed(1)}x${before.height.toFixed(1)} and ${after?.w.toFixed(1)}x${after?.h.toFixed(1)})`);
    await page.locator(".desk-toast").getByRole("button", { name: "Undo" }).first().click();
    await page.locator('[data-block="oldsk"][data-kind="sketch"]').waitFor({ timeout: 5000 });
    ok(true, "and Undo makes it a sketch again");
    await ctx.close();
  }
  // a phone: the ink row in one row of 44 px buttons that scrolls sideways; a finger scrolls (Finger off) and says how to draw; a stylus draws; no sideways scroll; axe
  {
    const { ctx, page } = await openReader(phone(390, 844));
    await page.getByRole("radio", { name: "Notes" }).click();
    await page.locator(".nb-bar").waitFor({ timeout: 10000 });
    await pageTab(page, "Ink page").click();
    await until(async () => (await page.locator(".nb .nb-inksvg path").count()) >= 3, { ms: 10000, what: "the ink on a phone" });
    const inside = await page.evaluate(() => {
      const el = document.querySelector('.nb [data-block="it2"] [data-ink-text]');
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const i = n.data.indexOf("baseline");
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + 8);
        const w = r.getBoundingClientRect();
        const c = document.querySelector(".nb .nb-inksvg path").getBoundingClientRect();
        const cx = c.left + c.width / 2, cy = c.top + c.height / 2;
        return cx > w.left - 6 && cx < w.right + 6 && cy > w.top - 6 && cy < w.bottom + 6;
      }
      return false;
    });
    ok(inside, "on a phone (390 px, the lines break elsewhere again) the circle is round its word");
    await page.getByRole("toolbar", { name: "Format" }).getByRole("button", { name: "Draw" }).click();
    const row = page.getByRole("toolbar", { name: "Draw on this page" });
    await row.waitFor();
    const sizes = await row.locator("button").evaluateAll((els) => els.filter((e) => e.offsetParent).map((e) => Math.round(Math.min(e.getBoundingClientRect().width, e.getBoundingClientRect().height))));
    ok(sizes.every((s) => s >= 44), `the ink row's buttons are 44 px or more on a phone (${Math.min(...sizes)} px the smallest)`);
    ok((await row.getByRole("button", { name: /^Colour/ }).isVisible()) && !(await row.getByRole("radio", { name: "Blue" }).isVisible()), "the colours open from one button on a phone");
    await row.getByRole("button", { name: /^Colour/ }).click();
    await row.getByRole("radio", { name: "Blue" }).click();
    ok(!(await row.getByRole("radio", { name: "Blue" }).isVisible()), "a colour picked closes them");
    const n0 = await page.locator(".nb .nb-inksvg path:not([d=''])").count();
    // a stylus draws (synthetic pen pointer events on the layer that takes the pen)
    await page.evaluate(() => {
      const el = document.querySelector(".nb-inkcatch");
      const r = document.querySelector('.nb [data-block="it1"]').getBoundingClientRect();
      const ev = (type, x, y) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: "pen", pressure: 0.6, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1, button: 0, isPrimary: true }));
      ev("pointerdown", r.left + 40, r.top + 8);
      for (let i = 1; i < 10; i++) ev("pointermove", r.left + 40 + i * 8, r.top + 8 + (i % 2) * 6);
      ev("pointerup", r.left + 120, r.top + 8);
    });
    await until(async () => (await page.locator(".nb .nb-inksvg path:not([d=''])").count()) === n0 + 1, { ms: 5000, what: "the stylus's stroke" });
    ok(true, "a stylus draws on a phone");
    ok((await page.locator(".nb-inkcatch").evaluate((el) => getComputedStyle(el).touchAction)).includes("pan-y"), "with Finger off one finger scrolls the page (touch-action: pan-y)");
    await page.evaluate(() => {
      const el = document.querySelector(".nb-inkcatch");
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 9, pointerType: "touch", clientX: 100, clientY: 400, isPrimary: true }));
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 9, pointerType: "touch", clientX: 100, clientY: 400, isPrimary: true }));
    });
    await page.locator(".desk-toast").filter({ hasText: "Turn on Finger" }).waitFor({ timeout: 5000 });
    ok(true, "a finger with Finger off draws nothing and says how to turn it on");
    ok(await noSideways(page), "no sideways scroll on a phone in Draw mode");
    await page.locator(".desk-toast").first().waitFor({ state: "detached", timeout: 12000 }).catch(() => {});
    await axe(page, "Draw mode on a phone, 390");
    if (process.env.INK_SHOTS) await page.screenshot({ path: join(process.env.INK_SHOTS, "ink-phone-drawmode.png") });
    await page.keyboard.press("Escape");
    if (process.env.INK_SHOTS) await page.screenshot({ path: join(process.env.INK_SHOTS, "ink-phone.png") });
    await ctx.close();
  }

  ok(errors.length === 0, `no errors on the page (${errors.length})`);
  for (const e of errors.slice(0, 8)) console.log(`        ${e}`);
} catch (e) {
  console.error(e);
  countFailure();
} finally {
  await browser.close();
  idp.close?.();
}
finish("notebook (phases 2, 2.5 and ink on the pages) e2e passed");
