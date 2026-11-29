import { m } from "motion/react";
import { FileWarning } from "lucide-react";
import type { ReactNode } from "react";
import { MAX_DOC_BYTES, MAX_DOCS_PER_USER, MAX_REFERENCES } from "@scholar/shared";
import { easeOut } from "../../lib/motion";
import { LEGAL, LEGAL_COMPLETE } from "../../lib/legal";

/** A detail that is not filled in yet shows as a visible marker, never as an empty gap. */
function Fill({ value, what }: { value: string; what: string }) {
  return value ? <>{value}</> : <mark className="legal-fill">[{what}: to be added]</mark>;
}

function Layout({ title, intro, updated, children }: { title: string; intro: string; updated?: boolean; children: ReactNode }) {
  return (
    <m.article className="legal" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: easeOut }}>
      <p className="eyebrow">{LEGAL.product}</p>
      <h1 className="legal-title">{title}</h1>
      <p className="legal-intro">{intro}</p>
      {!LEGAL_COMPLETE && (
        <p className="legal-draft" role="note">
          <FileWarning size={18} aria-hidden="true" />
          <span>
            <strong>Draft.</strong> This text describes what the service really does today, but it has not been read by a lawyer yet and some contact details are still to be added (shown like
            this: <mark className="legal-fill">[to be added]</mark>). It is not yet a binding agreement.
          </span>
        </p>
      )}
      {updated && LEGAL.effective && <p className="legal-date">In force since {LEGAL.effective}.</p>}
      <div className="legal-body">{children}</div>
    </m.article>
  );
}

const Contact = () => (
  <p>
    <Fill value={LEGAL.entity} what="who runs the service" />
    <br />
    <Fill value={LEGAL.address} what="postal address" />
    <br />
    E-mail: <Fill value={LEGAL.contactEmail} what="contact e-mail" />
  </p>
);

/* ---------------------------------------------------------------- how we verify */

export function HowWeVerifyPage() {
  return (
    <Layout title="How we verify" intro="What “verified” means in this service, how it is checked, and where it can be wrong. Every number here comes from our own tests and will move; the tests run on every change and every week.">
      <h2>The one rule</h2>
      <p>
        <strong>No citation is ever written by AI.</strong> Every paper you see is a record we fetched from OpenAlex, Semantic Scholar, Crossref, PubMed, arXiv, CORE or DOAJ. An AI model may read your text and help find papers, but it never
        produces a reference.
      </p>

      <h2>Search results</h2>
      <ul>
        <li>Five services are searched at once and duplicates are merged by DOI.</li>
        <li>Your search words, and the titles and first lines of the abstracts of the best papers found, are turned into numbers by the private AI service we run, only to put the closest papers first. Nothing is kept.</li>
        <li>Every DOI is checked: does it exist, and does the registered title agree with the record? A DOI that fails is removed from the result, so you cannot cite something that is not there.</li>
        <li>Every DOI is checked against Retraction Watch data (through Crossref), and retracted papers are marked clearly.</li>
      </ul>

      <h2>The Reference Verifier</h2>
      <p>For each reference you paste (up to {MAX_REFERENCES} at a time), we look for a real record and compare it. There is no AI in this step; it is fixed rules you can read:</p>
      <ul>
        <li><strong>Verified</strong>: the record&apos;s title is covered by your reference, at least one of author or year matches, and nothing contradicts it.</li>
        <li><strong>Details don&apos;t match</strong>: a real paper with this title (or this DOI) exists but the authors or year differ. This is the classic pattern of an AI-made reference.</li>
        <li><strong>Not found</strong>: nothing in Crossref or OpenAlex matches. This can mean the reference is invented, or that it is a book, thesis, report, web page or regional journal that these databases do not index. We say which, when we can.</li>
        <li><strong>Could not check</strong>: a database was unreachable. This is never shown as verified or as not found.</li>
      </ul>
      <p>How it did in our tests:</p>
      <ul>
        <li>100 real references in five styles: <strong>98 verified</strong>.</li>
        <li>60 real references drawn at random, half from Indian institutions: <strong>57 verified</strong> (95%).</li>
        <li>70 invented references (invented papers, real titles with invented authors, real papers with the year moved, DOIs that do not exist): <strong>0 verified</strong>.</li>
        <li>175 references taken from five real PDFs: <strong>78% verified</strong>. Most of the rest were books, reports, web pages and Wikipedia, which are not in these databases.</li>
      </ul>
      <p>A reference that is not verified is not necessarily wrong. A reference that is verified has a real record behind it, but you should still read the paper you cite.</p>

      <h2>Questions about your paper</h2>
      <ul>
        <li>The text of your PDF is split into passages. For your question we pick the most relevant ones and give only those to the AI.</li>
        <li>The AI must answer from those passages and quote them. <strong>We then check that each quote really is in your paper</strong>, word for word (ignoring spacing and punctuation). A quote that is not there is dropped, and the answer is marked as unverified.</li>
        <li>If the paper does not cover the question, it says so instead of guessing.</li>
        <li>Click a source to jump to the page and see it highlighted.</li>
      </ul>
      <p>In our weekly test (35 questions on five papers, one in Hindi each): 24 of 24 answerable questions answered correctly, 10 of 10 unanswerable ones declined, and every source verified. A model can still misread a passage that it quotes correctly, so use the highlighted source, not the sentence alone.</p>

      <h2>Idea Check</h2>
      <ul>
        <li>You approve the exact search that is sent (it never contains your idea or your file) before anything is searched.</li>
        <li>We list the closest papers and every search that was run, including any that failed.</li>
        <li><strong>We do not say whether your idea is new.</strong> Research on AI judges shows they are poor at that. Not finding a paper means it is not in these databases; it does not mean it does not exist. Theses, many regional journals and unpublished work are mostly missing.</li>
      </ul>

      <h2>Literature scan</h2>
      <ul>
        <li>You give a topic; a private AI splits it into sub-questions, and you read and change them, and the English search words for each, before anything is searched.</li>
        <li>Each sub-question is searched and answered the same way as in the prompt box: a short answer written from the <strong>abstracts</strong> of the papers found, each claim tied to a sentence of an abstract and checked by us. A claim that cannot be checked is not shown. A sentence without a source number is wording that connects the claims, not a finding.</li>
        <li>Nothing in the report is written after those checks: it is the checked answers, in order, with one numbered list of sources. A sub-question the papers could not answer is shown as such, with the reason; that is common, and it is not a failure of the scan.</li>
        <li><strong>It is a map of what the abstracts of the papers found say, not a systematic review.</strong> Full papers are not read, only the first papers a search returns are used, and papers that are not in the databases are missing.</li>
      </ul>

      <h2>Where it can go wrong</h2>
      <ul>
        <li>The databases have mistakes (wrong authors, wrong years, duplicate records). We show what they say.</li>
        <li>Scanned papers (PDFs made of page pictures) are read by two AI models that check each other. Where they agree the page is used; where they do not, the page is marked as not read reliably and left out of answers. Two models can still make the same mistake, so check numbers and names on the page. Highlighting and notes need selectable text, which a scan does not have. Handwriting and most scripts other than English and Devanagari are not supported.</li>
        <li>A reprint can have a later year than the original, which we report as a year difference.</li>
        <li>Found a mistake? Use “Report a problem” on the answer, the reference or the idea search. It goes straight to us and we use it to improve the tests.</li>
      </ul>
    </Layout>
  );
}

/* ---------------------------------------------------------------- privacy */

export function PrivacyPage() {
  return (
    <Layout title="Privacy policy" intro="What we keep about you and your work, who else sees it, and how to delete it. In plain words." updated>
      <h2>Who we are</h2>
      <p>{LEGAL.product} is run by:</p>
      <Contact />
      <p>
        For India&apos;s Digital Personal Data Protection Act, 2023, we are the “data fiduciary” for the information described here. Complaints about personal data go to our grievance contact:{" "}
        <Fill value={LEGAL.grievanceName} what="grievance officer's name" />, <Fill value={LEGAL.grievanceEmail} what="grievance e-mail" />.
      </p>

      <h2>What we keep</h2>
      <table className="legal-table">
        <caption className="sr-only">What is kept, why, and for how long</caption>
        <thead>
          <tr><th scope="col">What</th><th scope="col">Why</th><th scope="col">How long</th></tr>
        </thead>
        <tbody>
          <tr><td>Your name, e-mail address (Google) or ORCID iD, and profile picture link, from the account you sign in with. We never see a password.</td><td>To sign you in and show who you are</td><td>Until you delete your account</td></tr>
          <tr><td>A sign-in session (a cookie; only a scrambled form is stored)</td><td>To keep you signed in</td><td>30 days, or until you sign out</td></tr>
          <tr><td>Your library: papers you saved from search results (public information about published papers). While you are signed in, the DOI of each is checked against Crossref&apos;s retraction data about once a week, and if one has been retracted you get a notice (its title and when it was found) until you dismiss it or remove the paper. A library kept only in your browser is not checked</td><td>So you can find them again, and so you do not cite a paper that has been withdrawn</td><td>Until you remove them or delete your account</td></tr>
          <tr><td>Papers you upload: the PDF, the text read from it, a searchable index of that text, what we found in it (title, DOI, references), and your questions and the answers. Also what you add to a paper: highlights and notes (including pages of notes you write in the reader, with the passages you quote into them, pictures you add to your note pages and answers from the reader's agents you keep there), drawings (pen and highlighter strokes), tags, whether it is to read, being read or done, and the page you reached</td><td>To let you read and ask questions about your paper</td><td>Until you delete the paper or your account. Up to {MAX_DOCS_PER_USER} papers of {MAX_DOC_BYTES / 1024 / 1024} MB each</td></tr>
          <tr><td>A paper you share: the e-mail addresses of the people you share it with and the role you gave each (view, comment or edit), when each last opened it, whether it is open to anyone with its link (a scrambled form of the link, never the link itself), and the comments people write on it, with who wrote them</td><td>So that the people you chose, and only they, can open it, and so that a comment shows who wrote it</td><td>Until you remove the person, stop sharing, or delete the paper or your account. A comment is deleted with the paper; if its author deletes their account, it stays, by “a former member”</td></tr>
          <tr><td>Papers kept for offline reading, only if you switch that on in Settings: the paper&apos;s PDF, your notes and drawing, and a drawing you made without a connection that has not been sent yet. They are kept in your browser&apos;s storage on that device and are not sent anywhere</td><td>So you can read and draw without a connection</td><td>Until you switch it off, sign out, remove the paper from the device, or clear the browser&apos;s data. The ten papers opened last are kept</td></tr>
          <tr><td>The conversations of the prompt box on Home: what you asked and what came back, with the papers listed, and the text of an idea you check there (not its search plan or the papers found for it). If you edit a question, the version it replaced and the messages that followed it (up to five versions of a message). A note of which account the chat belongs to, kept with each chat. A private chat is not kept at all</td><td>So you can come back to them and go back to a version you edited</td><td><strong>Kept only in your browser</strong>, never on our servers (a follow-up carries a few earlier questions, and the start of the latest answer, through our servers without keeping them: see “Your papers and ideas”). Removed when you sign out, when a different person signs in on this browser, from Settings, when you delete the chat, or when you clear the browser&apos;s data. If your sign-in only runs out, the chats stay in this browser, out of sight, until you sign in again. The thirty latest are kept (chats that are out of sight are the first to go when there is no room)</td></tr>
          <tr><td>The text of open-access papers that people ask about: the paper's text cut into passages, with a numeric fingerprint of each so a question can find the right ones, and the file it was read from. It is public text; <strong>nobody is recorded as having asked</strong>. Only how many new papers you brought in today is counted against your account, for a daily limit</td><td>So the next question about the same paper is quick, and the publisher is asked once, not once per person</td><td>Kept while the service runs; a paper can be removed on request. The count of the day: 35 days</td></tr>
          <tr><td>Literature scans: the topic you wrote, the sub-questions you approved, and what the scan found (the checked answers and the sources they cite, which are public records). <strong>If you choose to share a scan by a link</strong>, anyone who has the link can read it, without signing in, until the scan is removed or you stop sharing; what they see is the topic, the sub-questions and the report, not your name or e-mail</td><td>So the scan can run on our servers while you do something else, and so you can come back to it from this or another device</td><td><strong>One day</strong>, then removed. You can delete a scan at once, it is part of your data export, and it goes with your account. How many scans you started today is counted for a daily limit: 35 days</td></tr>
          <tr><td>Your ideas in Idea Check</td><td>—</td><td><strong>Not stored.</strong> The text is read, a search is planned, and nothing is kept</td></tr>
          <tr><td>Reports you send with “Report a problem”, with what the page says it sends</td><td>To fix mistakes and improve the tests</td><td>One year, or until you delete your account</td></tr>
          <tr><td>How much AI you used (a count of tokens, the model, the kind of request, how long it took, whether it worked), tied to your account but never the text</td><td>To keep use fair and to see what the service costs</td><td>90 days</td></tr>
          <tr><td>Technical logs: the page asked for, the result and how long it took. No page content, no questions, no ideas</td><td>To find and fix faults</td><td>Short-lived, as kept by our hosting service</td></tr>
          <tr><td>A short-lived record that a request to store a paper or send a report has already been handled: a random key and our reply (which names the paper or the report, not its text)</td><td>So a retry after a lost connection does not store it twice</td><td>One day</td></tr>
          <tr><td>A short note that you read the privacy text, and which version</td><td>So we can show we asked</td><td>Until you delete your account</td></tr>
          <tr><td>Errors from the app (the kind of error, a shortened message, where in the code, which page), sent to an error-tracking service</td><td>To find bugs. Anything that looks like an e-mail address, a link or an id is removed first, and no one&apos;s name, address or text is included</td><td>For the period that service keeps them</td></tr>
        </tbody>
      </table>
      <p>We do not use advertising or analytics cookies and we do not track you across other sites. The one cookie is the sign-in session. Your reading preferences (theme, text size) stay in your browser.</p>

      <h2>Your papers and ideas</h2>
      <ul>
        <li>They are <strong>private to your account</strong>. Other users cannot see them, unless you share a paper (see “Sharing a paper” below). We do not read them as part of running the service; the people who run it can reach the database in order to fix a fault, but the admin page shows numbers only.</li>
        <li><strong>Sharing a paper.</strong> You can share one of your papers, with its highlights and notes, with people you name by e-mail, or with anyone who has its link. We keep the e-mail addresses you add, so that the right person can open it, until you remove them or stop sharing. People you share with see the paper and its notes, not your other papers or your questions to the AI. Comments are kept with the paper and deleted with it. A link can be reset or switched off at any time, and stops working at once. When you add someone, an invitation is sent to that address through our e-mail service. It shows your name, the paper&apos;s title, a small picture of its first page and any message you add; the address, the picture and the message are used only to send that invitation and are not kept. The address you type is used for nothing but letting that person open the paper, and is deleted when you remove them, stop sharing, or delete the paper or your account.</li>
        <li><strong>Seeing each other on a shared paper.</strong> While you have a shared paper open, the people it is shared with can see your name, which page of the paper or of its notes you are on, and which note you are typing in and where in it. This is shown only while you are there and is not kept.</li>
        <li>To answer a question or plan a search, the relevant text is sent to a private AI service that we run. When you ask about your highlights, those highlights and the notes you wrote on them are sent in the same way. For a scanned paper, a picture of each page is sent to the same service to be read; the picture is not stored by us, and the text that was read is kept like any other text of your paper. We use only AI services whose terms say they do not keep or train on what we send. <strong>Your papers, questions and ideas are never sent to any other AI service</strong>, and are never used to train any AI.</li>
        <li>Idea Check sends the search you approved, and only that, to OpenAlex, Semantic Scholar, PubMed, arXiv and CORE. They can see those words and our service&apos;s address, not you or your file. Look at the search before you send it; remove anything you would rather not share.</li>
        <li>A search you make in the prompt box on Home is sent, as the words you wrote, to OpenAlex, Semantic Scholar, Crossref, PubMed and DOAJ (the Directory of Open Access Journals); with <strong>Indian sources</strong> turned on, to OpenAlex and DOAJ only. For a follow-up that depends on what came before (“only after 2020”, “and in children?”), the search words can carry topic words from your earlier messages, so that the search is about the right thing; they are shown on the answer as “I searched for”. The sources can see those words and our service&apos;s address, not you. If you are signed in, your question (for a follow-up, as it was rewritten to stand on its own) and the abstracts of the papers found are also sent to the AI service above, to write a short answer, and once more, with the finished answer, so that each claim is read against the sentences it cites; each claim of it is tied to a sentence of an abstract and checked by us. If the papers found do not answer your question, your question alone (for a follow-up, as it was rewritten to stand on its own, with no earlier message) is also sent to the same AI service for a short background from general knowledge, which is shown under a label that says it is not from a paper and never cites one. A greeting or a thanks is answered by the page itself and sent nowhere. If you press “Use these exact words” under a follow-up, or remove a year filter, the words shown are searched as they are shown, as a search you chose yourself: no earlier message goes with it. What you ask and the answers are kept only in your browser.</li>
        <li><strong>Earlier messages in the same conversation.</strong> When you are signed in and write in Auto, your browser sends the last earlier questions of that conversation (up to three), each with the English search words it was searched with, the years it was limited to and the titles and years of the papers its answer cited, and up to the first 500 characters of the latest answer (without its source numbers, links and DOIs), to our server with every new message after the first. The AI service reads the questions, search words and titles only when the new message cannot stand alone (“only after 2020”, “and in children?”, or a message we cannot tell stands on its own), and only to read what it refers to and to write the English search words (see above); it is never given an earlier answer for that. When the message asks about the answer itself (“explain that simpler”, “in Hindi”, “tell me more about paper 2”), the start of the latest answer is also given to the AI that writes the new answer, as background to understand the request and never as evidence, and the new answer is checked against the abstracts again like any other. The AI that writes the answer, and the one that writes the background, are asked the question as it was rewritten to stand on its own (or, for a message left as it was, together with the English search words made for it), and either can carry words from the earlier messages. The check that reads each claim against its sentence, and Check strictly, are not given your earlier messages. We do not keep them: the AI log holds only counts and the kind of call (tokens, the model, the name of the call, how long it took, whether it worked), tied to your account, never a word of what you wrote. Nothing from an Idea Check, and no message longer than 300 characters (a pasted list of references, for example), is carried this way. When you choose Search papers yourself, no earlier message is sent. <strong>Nothing from another chat</strong> is ever sent with a message: each chat leans only on its own earlier messages.</li>
        <li>When you write in Auto, your browser also sends a short record of the earlier turns of the same chat (your earlier messages, the first 300 characters of each reply and the titles of the papers it listed), so that a message like “the second paper” or “only after 2020” can be understood. It goes only to the private AI service we run, it is not kept, nothing from another chat is ever in it, and of how a message was understood we keep only counts, never your words.</li>
        <li><strong>Copy and Edit.</strong> Copying a message or an answer happens in your browser and sends nothing. If you edit a question and send it again, it is a new question like any other. The version it replaced, and the messages that followed it, stay in your browser (up to five versions of a message are kept) until you delete the chat, and are never sent anywhere.</li>
        <li>When you ask for an Idea Check in the conversation, it is the same Idea Check as on its own page: the idea is read by the AI service above, you see and approve the search plan before anything is searched, and only that plan goes to the public sources. Nothing about the idea is stored by us, and it is not sent again with a later question.</li>
        <li>With <strong>Auto</strong> chosen in that box and you signed in, the beginning of what you write (up to about 1,500 characters: a question, a list of references, a description of an idea) is also sent to that AI service, only to decide which tool it belongs to, to read what a follow-up refers to (with the earlier messages described above) and, when it is not written in English or leans on an earlier message, to put the topic into English search words. Those English words, and not your own, are then what the search sources see. If you are not signed in, nothing is sent to an AI service and your browser sends no earlier message: simple rules decide, and a message in another language is searched as you wrote it. When you choose a tool yourself, Auto does not read what you write, and no earlier message is sent. We do not keep the message or the earlier messages that went with it; the AI log holds only counts and the kind of call, never a word of what you wrote.</li>
        <li>When you press <strong>Ask this paper</strong> on a search result, your question and the passages of that paper are sent to the AI service above, under the same rules (never kept, never used for training). Our server downloads the paper from Europe PMC, arXiv, or the free copy that OpenAlex lists; they can see our service&apos;s address and the paper&apos;s identifier, not you. The answer is shown to you and not stored by us.</li>
        <li>A <strong>Literature scan</strong> sends your topic to the AI service above, only to propose sub-questions. It is kept on our servers for a day (see the table), is shared with others only if you make a link and give it to them, and is never sent to a search source: only the English search words you saw and approved are, to OpenAlex, Semantic Scholar, Crossref and PubMed (with <strong>Indian sources</strong> turned on, to OpenAlex and DOAJ instead), who can see those words and our service&apos;s address, not you. The abstracts of the papers found are sent to the AI service above to write each answer, under the same rules (never kept, never used for training).</li>
        <li>Once a week, in the background, we ask Crossref whether the papers saved in signed-in libraries have been retracted. Only DOIs are sent, in groups, with nothing about who saved them; Crossref sees our service&apos;s address, not you. What we learn (a DOI and whether it is retracted) is kept without any link to a person; the notice for you is kept with your account.</li>
        <li>The references you verify are sent as text to Crossref and OpenAlex to find the record. We keep the verdict (not your text) for up to a day so a repeat is fast.</li>
        <li>If you connect an AI app (such as Claude or ChatGPT) to your Sodhsetu account, what it sends to Sodhsetu&apos;s tools (a search, a list of references, DOIs, a question about a paper, a claim to check) is handled exactly as on this website: a search goes to the public indexes named above, references are checked at Crossref and OpenAlex and DOIs at Crossref, a question about a paper or a claim to check is sent with the paper&apos;s text to the private AI service we run and counts against your daily AI allowance, a verdict (never your text) is kept for up to a day, and we keep only counts: which tool was used, by which app, how long it took and whether it worked. An app you allow to use your library can see the papers you saved and save a paper you agreed to save. What the app does with the answers is up to that app and its own privacy terms. You can disconnect an app at any time in Settings, under Connected apps.</li>
        <li>In Auto, when your message is a list of references, DOIs with a question about retraction, or a question about one paper of the conversation or one of your own papers, the tool runs in the reply itself instead of being offered: references are checked at Crossref and OpenAlex and DOIs at Crossref, exactly as on Check references; a question about a paper of the conversation is answered as Ask this paper answers it (only when you are signed in, and it counts against your daily AI allowance and the papers read for you each day); and a question about one of your own papers is answered as on that paper&apos;s page and kept with that paper&apos;s questions. Idea Check and the literature scan still start only when you choose them. A verdict (never your text) is kept for up to a day, and of the conversation we keep only counts of which tool ran.</li>
      </ul>

      <h2>Who else handles data (our service providers)</h2>
      <ul>
        <li><strong>Our hosting provider</strong>: runs the service, stores the database and files, runs the AI that reads your text, and sends the invitation e-mail when you share a paper with someone. Data may be processed in data centres outside India.</li>
        <li><strong>Google</strong> and <strong>ORCID</strong>: only when you choose to sign in with them.</li>
        <li><strong>OpenAlex, Semantic Scholar, Crossref, PubMed, arXiv, CORE, DOAJ, doi.org</strong>: public databases we ask about papers. See above for what they receive.</li>
        <li><strong>Sentry</strong>: receives the error reports described in the table.</li>
        <li>We do not sell personal data and do not share it for advertising.</li>
      </ul>

      <h2>Your rights, and how to use them</h2>
      <ul>
        <li><strong>See what we hold</strong>: Settings and data, then Export my data. You get your account details, library, uploaded papers with your questions, notes and drawings, reports, literature scans and retraction notices as one file. The counts of your AI use (tokens, never your text) and the chats in your browser are not in it.</li>
        <li><strong>Delete</strong>: delete one paper from its card, or your whole account in Settings and data. This removes your papers, their files, your questions, your library and your reports straight away. Copies in our hosting service&apos;s database backups can last up to 30 days more, and then expire. If we ever have to restore a backup, an account you deleted would come back with it; so for 35 days after you delete your account we keep one random account number (no name, e-mail or paper), only so that we can erase it again after a restore.</li>
        <li><strong>Correct</strong>: your name comes from Google or ORCID; change it there and it updates next time you sign in. For anything else, write to us.</li>
        <li><strong>Complain</strong>: to our grievance contact above. If you are not satisfied, India&apos;s Data Protection Board is the next step.</li>
        <li><strong>Withdraw</strong>: you can stop at any time. Deleting your account withdraws everything.</li>
      </ul>

      <h2>Children</h2>
      <p>The service is for researchers, students and teachers aged 18 and over. We do not knowingly collect data from children.</p>

      <h2>Changes</h2>
      <p>
        If this text changes in a way that matters, we will ask you to read it again before you upload a paper, check an idea or run a literature scan, and we will say here what changed. The prompt box on Home does not ask first, so what changed for it is
        written here too.
      </p>
      <p>Latest change (21 November 2026): an invitation to a shared paper now shows your name, the paper&apos;s title, a small picture of its first page and any message you add, and the people a paper is shared with can see where in a note you are typing, not only which note. See “Sharing a paper” and “Seeing each other on a shared paper”.</p>
      <p>Change before it (20 November 2026): while you have a shared paper open, the people it is shared with can see your name, which page of the paper or of its notes you are on, and which note you are typing in. This is shown only while you are there and is not kept. See “Seeing each other on a shared paper”.</p>
      <p>Change before it (19 November 2026): the answers of the paper reader&apos;s agents (Ask, Explain, Critique) that you add to your notes are kept with the paper like your other notes: seen by you and the people you share the paper with, in your data export, and deleted with the paper or your account. What is sent to the AI service to make an answer is as described under “Your papers and ideas”. See “What we keep”.</p>
      <p>Change before it (19 November 2026): you can share one of your papers, with its highlights and notes, with people you name by e-mail (they can view, comment or edit) or with anyone who has its link (view or comment). We keep the addresses you add only so that the right person can open it, and send each of them one invitation through our e-mail service; comments are kept with the paper. See “Sharing a paper” and “What we keep”.</p>
      <p>Change before it (18 November 2026): what you add to a paper now also includes pictures you add to your note pages. They are kept with the paper, seen only by you, in your data export, and deleted with the paper or your account (a picture you take out of your notes is deleted ten minutes later, so that Undo can bring it back). Before a picture is sent it is made smaller in your browser and its camera data (such as the place and the time it was taken) is removed; nothing is sent to any AI model or other service. See “What we keep”.</p>
      <p>Change before it (17 November 2026): what you add to a paper now includes pages of notes you write in the new paper reader, with the passages you quote into them. They are kept with the paper, seen only by you, in your data export, and deleted with the paper or your account; nothing new is sent to any AI model or other service. See “What we keep”.</p>
      <p>Change before it (10 November 2026): in Auto, a list of references, DOIs with a question about retraction, or a question about one paper is now answered by running that tool in the reply itself, instead of offering it; Idea Check and the literature scan still start only when you choose them. See “Your papers and ideas”.</p>
      <p>Change before it (9 November 2026): you can connect an AI app (such as Claude or ChatGPT) to your Sodhsetu account, first as a small trial; what such an app sends to Sodhsetu&apos;s tools is handled exactly as on this website. See “Your papers and ideas”.</p>
      <p>Change before it (6 November 2026): the prompt box on Home no longer uses your earlier chats. “Continue from an earlier chat” and the setting “Use my earlier chats” are gone, a message carries only earlier messages of its own conversation, and the few words that were kept with each chat so that your device could find it are removed from your browser. See “Your papers and ideas”.</p>

      <h2>Contact</h2>
      <Contact />
    </Layout>
  );
}

/* ---------------------------------------------------------------- terms */

export function TermsPage() {
  return (
    <Layout title="Terms of use" intro="The rules for using the service, in plain words." updated>
      <h2>What the service is</h2>
      <p>
        {LEGAL.product} helps researchers find papers, check references, ask questions about their own papers and see what already exists near an idea. It is a tool for your own judgement. It does not give
        legal, medical, academic-integrity or publishing advice.
      </p>

      <h2>Your account</h2>
      <ul>
        <li>You sign in with Google or ORCID. Keep your account to yourself, and tell us if you think someone else is using it.</li>
        <li>You must be 18 or over.</li>
        <li>You can delete your account at any time in Settings and data.</li>
      </ul>

      <h2>Your content</h2>
      <ul>
        <li>What you upload and write stays yours. You give us only the permission we need to run the service for you: store it, read it, send the relevant text to the AI service that answers, and show you the result.</li>
        <li>Upload only what you have the right to upload. Do not upload other people&apos;s confidential material, or anything you may not copy. Your uploads are for your own use and are not shared.</li>
        <li>Do not use the service to break the law, to harm others, to probe or overload it, or to collect its data in bulk. Limits (for example on papers, questions per day and searches per minute) protect everyone.</li>
      </ul>

      <h2>Accuracy: please read this</h2>
      <ul>
        <li>The results can be wrong. Databases have errors, PDFs are read imperfectly, and AI models can misread a passage even when they quote it correctly.</li>
        <li>“Verified” means a matching record was found; it does not mean the paper is good or that your claim about it is right. “Not found” does not mean a paper does not exist.</li>
        <li>You are responsible for what you cite, submit or publish. Check the sources yourself. See <a href="/how-we-verify">How we verify</a> for what each label means.</li>
      </ul>

      <h2>Third-party services and open data</h2>
      <p>Paper information comes from OpenAlex, Semantic Scholar, Crossref, PubMed, arXiv, CORE and DOAJ (theses on Shodhganga are listed as OpenAlex lists them; we do not fetch anything from Shodhganga), and retraction data from Retraction Watch through Crossref. Their data belongs to them and is used under their terms. They can change or stop at any time, and then parts of the service can be slow or unavailable.</p>

      <h2>The service itself</h2>
      <ul>
        <li>We work to keep it running but it is provided as it is, without a promise of being available or error-free. Features may change.</li>
        <li>To the extent the law allows, we are not liable for losses that come from relying on results, or from the service being unavailable. Nothing here limits any right you have that cannot be limited by law.</li>
        <li>We may suspend an account that breaks these rules, and will say why when we can.</li>
      </ul>

      <h2>Changes and law</h2>
      <p>We may update these terms and will tell you in the service before a change that matters takes effect. Indian law applies, and the courts of <Fill value={LEGAL.jurisdiction} what="city or state" /> can hear disputes, without taking away any right you have to go to another court under the law.</p>

      <h2>Contact</h2>
      <Contact />
    </Layout>
  );
}
