import { isKnownPath } from "./lib/known-path";
import { AnimatePresence, LazyMotion, MotionConfig, m } from "motion/react";
import { SearchX, WifiOff } from "lucide-react";
import { getThemePref } from "./lib/prefs";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Footer } from "./components/Footer";
import { currentChatState, isPrivateChat, startNewChat, useConversing } from "./lib/chat";
import { PRIVATE_LEAVE_WARNING, leaveWarning } from "./lib/leave";
import { PaperPreview } from "./components/PaperPreview";
import { OaAskSheet } from "./components/oa/OaAskSheet";
import { CompareSheet } from "./components/CompareSheet";
import { ResultCard, SkeletonCard } from "./components/ResultCard";
import { SearchBox } from "./components/SearchBox";
import { SourceStatus } from "./components/SourceStatus";
import type { View } from "./lib/view";
import { PapersPage } from "./components/papers/PapersPage";
import { takeAuthError, useAuth } from "./lib/auth";
import { easeOut } from "./lib/motion";
import { clearNotice, showNotice, useNotice } from "./lib/notice";
import { CommandPalette, ShortcutSheet, useGlobalKeys } from "./workspace/CommandPalette";
import { useBaseCommands } from "./workspace/baseCommands";
import { offlineOn, resumeOffline } from "./lib/offline";
import { openPreview } from "./lib/preview";
import { useSearch } from "./lib/search";
import { PAPERS_NAME } from "./lib/workspace";
import { Shell } from "./workspace/Shell";
import { HomePage } from "./workspace/HomePage";
import { NO_DRAFT, type Draft } from "@scholar/shared/src/trending-row";
import { LibraryPage, SettingsPage } from "./workspace/Pages";

// the intro page is its own chunk: people who are signed in never download it
const loadIntro = () => import("./workspace/intro/IntroPage");
const IntroPage = lazy(loadIntro);
// Pages that are not the first screen are chunks of their own, fetched when someone goes there (the first load has a size budget: apps/web/scripts/budget.mjs).
// The paper pages are not split off: they must open offline once reading offline is on.
const VerifyPage = lazy(() => import("./components/verify/VerifyPage").then((m) => ({ default: m.VerifyPage })));
const IdeaPage = lazy(() => import("./components/idea/IdeaPage").then((m) => ({ default: m.IdeaPage })));
const AuditPage = lazy(() => import("./components/audit").then((m) => ({ default: m.AuditPage })));
const LitscanPage = lazy(() => import("./components/litscan/LitscanPage").then((m) => ({ default: m.LitscanPage })));
const AdminPage = lazy(() => import("./components/admin/AdminPage").then((m) => ({ default: m.AdminPage })));
const PrivacyPage = lazy(() => import("./components/legal/LegalPages").then((m) => ({ default: m.PrivacyPage })));
const TermsPage = lazy(() => import("./components/legal/LegalPages").then((m) => ({ default: m.TermsPage })));
// The reader of a paper (today's, and the new one when the READER switch is on) is a chunk of its own too (docs/design/paper-reader.md, 14): it is fetched while the list of papers is on
// screen, in idle time, and at once when offline reading is on, so that a paper opened before still opens without a connection.
const loadReader = () => import("./components/papers/DocWorkspace");
const DocWorkspace = lazy(() => loadReader().then((m) => ({ default: m.DocWorkspace })));
// a shared paper's link, /s/<token> (docs/design/paper-share.md): a small chunk of its own that opens the link and goes to the paper
const ShareOpen = lazy(() => import("./components/papers/ShareOpen").then((m) => ({ default: m.ShareOpen })));
const HowWeVerifyPage = lazy(() => import("./components/legal/LegalPages").then((m) => ({ default: m.HowWeVerifyPage })));
// Someone who has never signed in on this browser is probably about to see the intro page: ask for its chunk now, in parallel with the "who am I" request, not after it.
if (typeof localStorage !== "undefined" && !(() => { try { return localStorage.getItem("scholar.signedin") === "1"; } catch { return false; } })()) void loadIntro();

const loadFeatures = () => import("./lib/motion-features").then((mod) => mod.default);

/**
 * The motion library's two providers, ABOVE the app (main.tsx puts `<App />` inside it). `LazyMotion` hands its context a new object every time it renders, and it renders whenever its parent does: kept inside
 * `App`, which renders for every letter typed in the box and every word of a reply being written, it made every motion component of the page render again each time (four hundred cards in a long conversation),
 * whatever `memo` said of the turns that hold them (measured, at a processor four times slower, in a conversation of twenty replies: a key press took 0.74 s with only the turns memoised, and 0.58 s with this). Here its parent never renders again, so its context
 * stays the same one, and it renders once more only when the animation features have been fetched.
 */
export function MotionRoot({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={loadFeatures} strict={false}>
        {children}
      </LazyMotion>
    </MotionConfig>
  );
}

type Sort = "relevance" | "citations" | "year";

type Route = { view: View; docId: string | null; /** /home: the home screen for people who are not signed in */ home?: boolean; /** /s/<token>: a shared paper's link */ shareLink?: true };
/** Real URLs for every page: / (search), /verify, /idea, /papers and /papers/<id>. No router library for five pages. */
const routeFromPath = (): Route => {
  const p = location.pathname.replace(/\/+$/, "");
  if (p === "/verify") return { view: "verify", docId: null };
  if (p === "/idea") return { view: "idea", docId: null };
  if ((p === "/literature-scan" || /^\/literature-scan\/shared\/[A-Za-z0-9_-]{43}$/.test(p))) return { view: "litscan", docId: null };
  if (p === "/citation-audit" || /^\/s\/a\/[A-Za-z0-9_-]{43}$/.test(p)) return { view: "audit", docId: null };
  if (p === "/admin") return { view: "admin", docId: null };
  if (p === "/privacy") return { view: "privacy", docId: null };
  if (p === "/terms") return { view: "terms", docId: null };
  if (p === "/how-we-verify") return { view: "how", docId: null };
  if (p === "/library") return { view: "library", docId: null };
  if (p === "/settings") return { view: "settings", docId: null };
  if (p === "/home") return { view: "search", docId: null, home: true };
  if (/^\/s\/[A-Za-z0-9_-]{43}$/.test(p)) return { view: "papers", docId: null, shareLink: true };
  const m = /^\/papers(?:\/([a-f0-9]{8,40}))?$/.exec(p);
  if (m) return { view: "papers", docId: m[1] ?? null };
  return { view: "search", docId: null };
};
const TITLES: Record<View, string> = { search: "Sodhsetu", verify: "Verify references · Sodhsetu", papers: `${PAPERS_NAME} · Sodhsetu`, idea: "Idea Check · Sodhsetu", litscan: "Literature scan · Sodhsetu", audit: "Citation Audit · Sodhsetu", admin: "Admin · Sodhsetu", privacy: "Privacy · Sodhsetu", terms: "Terms · Sodhsetu", how: "How we verify · Sodhsetu", library: "Library · Sodhsetu", settings: "Settings · Sodhsetu" };

export function App() {
  const { state, run, reset } = useSearch();
  const [query, setQuery] = useState(() => new URLSearchParams(location.search).get("q") ?? "");
  // what a Trending chip added to the text of the box (the year filter, the words it replaced): kept here next to the text, because both outlive the Home screen (a page opened from Home and the browser's Back
  // button draw it again with the text still in the box); the rules for it are in packages/shared/src/trending-row.ts and the Home page
  const [draft, setDraft] = useState<Draft>(NO_DRAFT);
  const [openOnly, setOpenOnly] = useState(false);
  const [hideRetracted, setHideRetracted] = useState(false);
  const [sort, setSort] = useState<Sort>("relevance");
  const notice = useNotice();
  const [route, setRoute] = useState<Route>(routeFromPath);
  const view = route.view;
  const inputRef = useRef<HTMLInputElement>(null);
  const homeRef = useRef<HTMLTextAreaElement>(null);
  const { user, status: authStatus } = useAuth();
  const conversing = useConversing();

  // Real URLs (/ and /verify) with back/forward support; no router library for two pages.
  useEffect(() => {
    const onPop = () => setRoute(routeFromPath());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    document.title = view === "search" && !user && !route.home && state.status === "idle" ? "Sodhsetu: research you can trust" : TITLES[view];
  }, [view, user, route.home, state.status]);
  // an address the app does not draw is shown as the home page with status 200 (the SPA fallback); keep it out of search engines
  useEffect(() => {
    const known = isKnownPath(location.pathname);
    let tag = document.head.querySelector<HTMLMetaElement>('meta[name="robots"]');
    if (!known) {
      if (!tag) { tag = document.createElement("meta"); tag.name = "robots"; document.head.appendChild(tag); }
      tag.content = "noindex";
    } else tag?.remove();
  }, [route]);
  useEffect(() => {
    if (view === "papers") window.scrollTo(0, 0);
  }, [view, route.docId]);

  const navigate = useCallback(
    (next: View, docId: string | null = null) => {
      if (next === view && docId === route.docId) return;
      const path = next === "verify" ? "/verify" : next === "idea" ? "/idea" : next === "litscan" ? "/literature-scan" : next === "audit" ? "/citation-audit" : next === "library" ? "/library" : next === "settings" ? "/settings" : next === "admin" ? "/admin" : next === "privacy" ? "/privacy" : next === "terms" ? "/terms" : next === "how" ? "/how-we-verify" : next === "papers" ? (docId ? `/papers/${docId}` : "/papers") : state.status === "idle" ? "/" : `/?q=${encodeURIComponent(query)}`;
      history.pushState(null, "", path);
      setRoute({ view: next, docId });
      window.scrollTo(0, 0);
    },
    [view, route.docId, state.status, query],
  );

  // a shared paper's link was opened: its paper, at the paper's own address (the token leaves the address bar and the history)
  const openShared = useCallback((docId: string) => {
    history.replaceState(null, "", `/papers/${docId}`);
    setRoute({ view: "papers", docId });
  }, []);

  // offline reading, when the reader has switched it on: the worker is kept registered and current
  useEffect(() => {
    resumeOffline();
  }, []);
  // the reader's chunk: wanted soon on the list of papers, and kept by the offline worker once it has been fetched
  useEffect(() => {
    if (view !== "papers" && !offlineOn()) return;
    const t = window.setTimeout(() => void loadReader().catch(() => {}), view === "papers" ? 600 : 3000);
    return () => window.clearTimeout(t);
  }, [view]);
  // the command palette (Ctrl+K) and the list of shortcuts (?)
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const openPalette = useCallback(() => { setSheetOpen(false); setPaletteOpen(true); }, []);
  const openSheet = useCallback(() => { setPaletteOpen(false); setSheetOpen(true); }, []);
  useGlobalKeys(openPalette, openSheet);

  // ?auth_error=... left by the server redirect becomes a dismissible banner
  useEffect(() => {
    const message = takeAuthError();
    if (message) showNotice(message);
  }, []);

  const submit = useCallback(
    (q: string) => {
      const clean = q.trim();
      if (clean.length < 2) return;
      setQuery(clean);
      history.replaceState(null, "", `?q=${encodeURIComponent(clean)}`);
      run(clean);
    },
    [run],
  );

  // Shareable link: ?q=... se load hone par search chalao
  useEffect(() => {
    const q = new URLSearchParams(location.search).get("q");
    if (q && routeFromPath().view === "search") submit(q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "/" se search focus (jab kisi input mein na ho)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && t?.tagName !== "INPUT" && t?.tagName !== "TEXTAREA") {
        e.preventDefault();
        (inputRef.current ?? homeRef.current)?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const results = useMemo(() => {
    let r = state.results;
    if (openOnly) r = r.filter((p) => p.oaUrl);
    if (hideRetracted) r = r.filter((p) => !p.retracted);
    if (sort === "citations") r = [...r].sort((a, b) => (b.citationCount ?? -1) - (a.citationCount ?? -1));
    if (sort === "year") r = [...r].sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
    return r;
  }, [state.results, openOnly, hideRetracted, sort]);

  const idle = state.status === "idle";
  const loading = state.status === "loading";
  const allFailed = state.status === "done" && state.results.length === 0 && Object.values(state.providers).every((p) => !p.ok);
  const empty = state.status === "done" && state.results.length === 0 && !allFailed;
  const filteredOut = state.results.length > 0 && results.length === 0;

  /** The Home screen as it is: the search is cleared, what was typed with it, and the page is at its top with the box ready. After "New chat" and after a chat is opened from the list. */
  const showHome = () => {
    reset();
    setQuery("");
    setDraft(NO_DRAFT);
    // signed-in people land on the home screen at "/", anonymous people on "/home" (the intro page is "/" for them)
    const homePath = !user ? "/home" : "/";
    if (view !== "search" || location.pathname !== homePath) {
      history.pushState(null, "", homePath);
      setRoute({ view: "search", docId: null, home: homePath === "/home" });
    } else {
      history.replaceState(null, "", location.pathname);
    }
    // "back to the start": the top of the page, with the box ready to type in; focusing must not scroll, or it would carry the reader down again
    window.scrollTo(0, 0);
    window.setTimeout(() => (inputRef.current ?? homeRef.current)?.focus({ preventScroll: true }), 0);
  };
  /**
   * The Home link, the logo and Home in the command palette: a NEW chat. From a conversation, or from any other page, the empty Home with a fresh chat ready (the conversation stays in the list of chats, as it does
   * after "New chat"); on the empty Home already, nothing is made: the box takes the focus and the page goes to its top, and what was typed stays. Something that is not kept anywhere (a private chat with messages in
   * it, an edit that was not sent) is asked about first: Home is pressed far more often than "New chat", and by slip.
   */
  const goHome = () => {
    const s = currentChatState();
    if (view === "search" && state.status === "idle" && s.active === null) {
      window.scrollTo(0, 0);
      window.setTimeout(() => (inputRef.current ?? homeRef.current)?.focus({ preventScroll: true }), 0);
      return;
    }
    const warning = leaveWarning() ?? (s.active !== null && isPrivateChat(s) && conversing ? PRIVATE_LEAVE_WARNING : null);
    if (warning && !window.confirm(warning)) return;
    if (s.active !== null) startNewChat();
    showHome();
  };
  useBaseCommands({ navigate, goHome, openSheet });
  /** The intro page's "Try it without signing in". */
  const startAnonymous = () => {
    history.pushState(null, "", "/home");
    setRoute({ view: "search", docId: null, home: true });
    window.scrollTo(0, 0);
  };

  const noticeEl = (
    <AnimatePresence>
      {notice && (
        <m.div className="notice" role="alert" initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.25, ease: easeOut }}>
          <span>{notice}</span>
          <button type="button" className="link-btn" onClick={clearNotice}>Dismiss</button>
        </m.div>
      )}
    </AnimatePresence>
  );
  const mainEl = (
    <main id="main" className="main" data-view={view === "papers" && route.docId ? "paper" : view}>
      <Suspense fallback={<p className="ws-page-lead" role="status" style={{ minHeight: "60vh" }}>Loading…</p>}>
      {view === "verify" ? (
        <VerifyPage />
      ) : view === "privacy" ? (
        <PrivacyPage />
      ) : view === "terms" ? (
        <TermsPage />
      ) : view === "how" ? (
        <HowWeVerifyPage />
      ) : view === "admin" ? (
        <AdminPage />
      ) : view === "idea" ? (
        <IdeaPage />
      ) : view === "audit" ? (
        <AuditPage />
      ) : view === "litscan" ? (
        <LitscanPage />
      ) : view === "library" ? (
        <LibraryPage />
      ) : view === "settings" ? (
        <SettingsPage />
      ) : view === "papers" ? (
        route.shareLink ? <ShareOpen onOpen={openShared} /> : route.docId ? <DocWorkspace key={route.docId} id={route.docId} onBack={() => navigate("papers")} /> : <PapersPage onOpen={(id) => navigate("papers", id)} />
      ) : (
      /* presenceAffectsLayout={false}: by default every render of this (it renders for every letter typed in the box) hands the whole page below it a new presence context, which makes every motion component of
          it render again, memo or not (four hundred cards of a long conversation: 0.4 s of every key press at a processor four times slower). Only one thing is shown here at a time (mode="wait"), so nothing around it
          has a layout to keep that this would tell. */
      <AnimatePresence mode="wait" initial={false} presenceAffectsLayout={false}>
        {idle ? (
          <m.div key="home" exit={{ opacity: 0, y: -12, transition: { duration: 0.18 } }}>
            <HomePage query={query} onQuery={setQuery} kept={draft} setDraft={setDraft} onOpenTool={(tool) => navigate(tool)} onOpenPaper={(id) => navigate("papers", id)} inputRef={homeRef} />
          </m.div>
        ) : (
          <m.div key="results" className="results-view" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: easeOut }}>
            <div className="results-head">
              <SearchBox value={query} onChange={setQuery} onSubmit={() => submit(query)} inputRef={inputRef} busy={loading} />
              <SourceStatus state={state} />
              {state.results.length > 0 && (
                <div className="filters" role="group" aria-label="Filters">
                  <button type="button" className="chip-btn" aria-pressed={openOnly} onClick={() => setOpenOnly((v) => !v)}>Open access only</button>
                  <button type="button" className="chip-btn" aria-pressed={hideRetracted} onClick={() => setHideRetracted((v) => !v)}>Hide retracted</button>
                  <label className="select-wrap">
                    <span className="sr-only">Sort by</span>
                    <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort by">
                      <option value="relevance">Sort: Relevance</option>
                      <option value="citations">Sort: Citations</option>
                      <option value="year">Sort: Newest</option>
                    </select>
                  </label>
                </div>
              )}
            </div>

            <ul className="results" aria-busy={loading} aria-label="Search results">
              {loading && state.results.length === 0 && [0, 1, 2, 3].map((i) => <SkeletonCard key={i} />)}
              <AnimatePresence initial>
                {results.map((p, i) => (
                  <ResultCard key={p.id} paper={p} index={i} onPreview={(paper) => openPreview(paper, results)} />
                ))}
              </AnimatePresence>
            </ul>

            {state.status === "error" && (
              <div className="empty" role="alert">
                <WifiOff size={28} aria-hidden="true" />
                <p className="empty-title">We could not reach the search service</p>
                <p>{state.error}. Check your connection and try again.</p>
                <button type="button" className="btn btn-primary" onClick={() => submit(query)}>Try again</button>
              </div>
            )}
            {allFailed && (
              <div className="empty" role="alert">
                <WifiOff size={28} aria-hidden="true" />
                <p className="empty-title">All sources are unavailable right now</p>
                <p>This is usually temporary. Please try again in a minute.</p>
                <button type="button" className="btn btn-primary" onClick={() => submit(query)}>Try again</button>
              </div>
            )}
            {empty && (
              <div className="empty">
                <SearchX size={28} aria-hidden="true" />
                <p className="empty-title">No papers found for “{state.query}”</p>
                <p>Try fewer or broader keywords, or search by the paper's DOI.</p>
              </div>
            )}
            {filteredOut && (
              <div className="empty">
                <p className="empty-title">No results match these filters</p>
                <button type="button" className="btn btn-ghost" onClick={() => { setOpenOnly(false); setHideRetracted(false); }}>Clear filters</button>
              </div>
            )}
          </m.div>
        )}
      </AnimatePresence>
      )}
      </Suspense>
    </main>
  );

  // people who are not signed in see the intro page at "/"; everyone else gets the rail and the home screen
  const onIntro = view === "search" && idle && !route.home && !user;
  const booting = onIntro && authStatus === "loading";
  // the first paint may have set the film's dark theme for a visitor at "/" (public/theme-init.js); when the intro is not what is shown after all, "Auto" is given back
  useEffect(() => {
    if (onIntro || booting) return;
    if (getThemePref() === "auto" && document.documentElement.getAttribute("data-theme") === "dark") document.documentElement.removeAttribute("data-theme");
  }, [onIntro, booting]);

  if (onIntro) {
    return (
      <>
        {noticeEl}
        {booting ? null : (
          <Suspense fallback={null}>
            <IntroPage onStart={startAnonymous} />
          </Suspense>
        )}
        <PaperPreview />
      </>
    );
  }
  return (
    <>
      <Shell view={view === "search" ? "home" : view} onNavigate={navigate} onHome={showHome} onHomeLink={goHome} title={view === "search" && idle ? "Home" : TITLES[view].replace(" · Sodhsetu", "")} focus={view === "papers" && !!route.docId} footer={view === "papers" || (view === "search" && conversing) ? null : <Footer />}>
        {noticeEl}
        {mainEl}
      </Shell>
      <PaperPreview />
      <OaAskSheet onOpenPapers={() => navigate("papers")} />
      <CompareSheet />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <ShortcutSheet open={sheetOpen} onOpenChange={setSheetOpen} />
    </>
  );
}
