# Citation Audit ("Kya mera citation sach bolta hai?"): design

Date: 6 Dec 2026 · Version 4.2 · Status: **owner ne approve kiya (6 Dec 2026)**; 4.2 mein gate split, figure/table rule aur drafts-target ka sudhaar · Language: Hinglish

Label key: **[owner]** = owner ka faisla · **[Claude]** = Claude ki call, owner jaanch le · **[anumaan]** = verify nahi hua.

## 1. Intent (kyun)

Priya, IIT/NIT mein PhD ka pehla saal, 2 hafte mein supervisor ko literature review ka draft deti hai. Draft mein 12 jagah likha hai "X ne yeh dikhaya [citation]". Sodhsetu batata hai ki 12 mein se kaunse citations us baat ko support nahi karte. Har verdict ke saath paper ki woh exact line dikhti hai jis par verdict tika hai. Priya supervisor ke pakadne se pehle galti sudhaar leti hai.

- **Kendra:** bharosemand verdict. Speed aur kam mehnat uske baad aate hain.
- **Sabse bura error:** galat "support karta hai". Isse Priya galat citation ko sahi maan legi.

## 2. Goals

1. Paste kiye gaye paragraph(s) aur reference list ke har citation ke liye ek verdict:
   - **Support karta hai**
   - **Aapne paper se zyaada kaha hai (overstated).** Farak saath mein bataya jaaye, jaise "paper: association · aapka text: causes" ya "paper: mice · aapka text: humans". [owner]
   - **Paper ka result ulta hai**
   - **Nahi mila**, scope ke saath (section 5.3)
   - **Check nahi ho paaya**, kaaran ke saath (section 5.4)
   - **Kai citations wala claim** (`[3–5]`): har paper ka verdict alag aayega. Claim ke upar ek combined line hogi: "milkar support karte hain", "milkar bhi poora support nahi karte", ya "kuch check nahi ho paaye". [owner]
2. Har verdict ke saath:
   - exact source sentence(s);
   - **kya padha gaya**: full text, sirf abstract, ya reference resolve nahi hua.
3. **Fail-closed, sirf Citation Audit mein.** [owner] Error, timeout, quota khatam, ya low confidence par verdict "check nahi ho paaya" hoga, kabhi "support" nahi. Chat ka claim judge aaj jaise chal raha hai waise hi rahega. Use fail-closed karna ek alag faisla hai, jo is design ka hissa nahi.
4. **Server par draft ka kuch store nahi hota.** [owner] Har citation ki jaanch ek stateless request hai. Sirf ek apvaad hai: jab user khud "Share" dabaaye (section 5.5).
5. User ke chunne par **shareable report**. [owner]
6. Launch se pehle **naape hue accuracy numbers** (section 7), jo public kiye ja sakein.

## 3. Non-goals (is version mein nahi)

- PDF upload mode, local-first mode, aur Zotero import. Yeh stage 3 hai, alag design banega.
- Shared "findings ledger".
- Hindi ya Hinglish draft. [anumaan] draft English mein hote hain. Stage 1 isko confirm karega.
- .docx ya LaTeX upload. Is version mein sirf paste.
- Citation theek karne ka sujhaav, ya naya paper dhoondhna.
- Figure aur table se claim jaanchna. Aise claims par system abstain karega (section 5.4).

## 4. Anti-goals (kaam kare tab bhi failure)

- Koi bhi path jahan judge fail ho aur verdict "support" dikhe.
- "Paper mein nahi hai" kehna, jab hum yeh saabit nahi kar sakte ki humne poora paper sahi tarah dekha.
- Priya ka draft text kisi public index, Gemini, third party, ya server ke storage (D1, R2, KV, logs) tak jaana, jab tak woh khud Share na kare.
- Aisa system jise ek developer debug na kar sake.

## 5. Decisions

### 5.1 Rollout order [owner]

**Stage 1: concierge test, 5 PhD students.** Code nahi likha jaayega. Owner har student ka paragraph aur reference list leta hai, aaj ke tools se haath se jaanchta hai, aur verdict report deta hai.

Har student ke liye kya naapna hai:

| Naap | Kyun |
|---|---|
| Kitne citations sach mein galat nikle (verdict ke hisaab se) | Stage 2 ki value ka saboot |
| Student ne kitne theek kiye | Asli use |
| Unpublished draft dene mein jhijhak | Privacy ka wada kitna zaroori hai |
| Report padhne ka samay, kaunsa label confuse karta hai | UI copy |
| **OA full-text coverage:** cited references mein se kitnon ka legal open-access full text mila [owner] | Stage 2 sirf OA par hai, isliye coverage kam hui to value bhi kam hogi |
| **Student ka field** (jaise CS, biology, social science) [owner] | Coverage aur claim ke type field ke hisaab se badalte hain [anumaan] |
| **Figure ya table par tike claims ka hissa** [owner] | Section 5.4 ka abstain kitna dikhega |
| **Har draft mein citations ki ginti** [owner] | Per-audit cap aur daily allowance isi distribution se tay honge (section 9) |
| **Mili asli galtiyon mein se kitnon ka full text OA tha** [owner] | Stage 2 sirf OA full text se "nahi mila" aur "overstated" pakad sakta hai. Galtiyan paywalled papers mein hon to stage 2 unhe nahi pakdega. |

**Stage 2 ki shartein:**
- Kam se kam 3/5 students ko asli galti mile, aur draft dene mein badi jhijhak na ho. [Claude]
- **Coverage ki shart outcome se judi hai** [owner]: concierge mein mili asli galtiyon mein se kam se kam **50%** aisi hon jinka full text OA tha [Claude: seema]. Isse kam ho to stage 3 (PDF mode) ko stage 2 se pehle laane par dobara socha jaayega. Saath mein yeh bhi report ho ki kitni galtiyan sirf abstract se pakdi ja sakti thi.

Consent lekar, in drafts ke citation pairs tuning set ka seed banenge (section 7).

**Stage 2: paste + open-access-only.** Is document ka baaki hissa isi ke baare mein hai.

**Stage 3: local-first PDF mode.** Baad mein, alag design.

### 5.2 Flow (stage 2): browser chalata hai, server stateless rehta hai [owner]

Orchestration browser mein hai. Server har request ka jawab deta hai aur kuch yaad nahi rakhta.

1. **Input (browser).** Paragraph(s) aur reference list paste hote hain.
   - Numbered (`[3]`, `[3–5]`) aur author-year (`(Sharma et al., 2021)`) dono support honge.
   - Ek audit mein citations ki cap Stage 1 ke naap se tay hogi: concierge drafts ki citations-per-draft distribution ka ~p90 [owner: naap se; Claude: p90]. Tab tak testing ke liye 15.
2. **Marker → reference matching (browser).**
   - Numbered style: list ke number se.
   - Author-year: pehle author ke surname aur saal se.
   - Koi marker match na ho, ya ek se zyaada references par fit baithe: "check nahi ho paaya (reference match nahi hua)". UI Priya se sahi reference chunne ko kahegi. Model andaaza nahi lagaayega.
3. **Reference resolve (server, stateless).**
   - Aaj ka Check references path (`apps/api/src/references/`) reuse hoga.
   - Public sources ko sirf reference ka metadata jaata hai.
   - Retracted paper ka verdict kabhi saada "support" nahi hoga. Laal "Support karta hai, lekin yeh paper retracted hai" dikhega. [Claude]
4. **Claim nikaalna (server, stateless).**
   - Paragraph private model (Workers AI) ko jaata hai. Jawab mein claim spans ki boundaries aur markers aate hain.
   - Claim ka text Priya ke sentence ka **exact span** hoga, paraphrase nahi.
   - Server kuch store nahi karta.
5. **Public paper ingest (Workflow, sirf public data).** [owner]
   - Workflow **sirf** open-access full text laane, parse karne aur cache karne ke liye hai. Usme sirf paper ID jaata hai, Priya ka koi text nahi.
   - Browser ingest ka status poll karta hai.
   - Full text na mile ya ingest fail ho: abstract use hoga.
6. **Har citation ki jaanch (server, ek stateless request).** Request mein ho: claim span, paper ID, aur chahe to text version. Server:
   - (a) cache se paper ka public text leta hai;
   - (b) retrieval karta hai (section 5.3);
   - (c) judge chalata hai;
   - (d) verdict gate lagata hai (section 5.4);
   - (e) verdict, sentence ids, evidence label, retrieval ke numbers aur trace lautata hai.
   - Request body aur claim text na log hote hain, na store.
7. **Combined verdict (server, stateless).** Kai citations wale claim ke liye browser ek aur request bhejta hai. Usme claim span aur har paper ke chune hue sentence ids hote hain. Server public sentences dobara laata hai aur judge poochhta hai: "kya yeh milkar poora claim support karte hain?". Agar kisi bhi paper ka verdict "check nahi ho paaya" hai, to combined line kabhi "milkar support" nahi hogi.
8. **Verdict cache (browser mein, server par nahi).** [owner ne cache maanga, jagah Claude ki call, kyunki goal 4]
   - IndexedDB mein. Key: (claim span ka hash, paper ID, paper text version, judge version).
   - Judge ya model badalne par purani entries bekaar ho jaayengi.
   - Browser data saaf hua to cache bhi gaya. Yeh sweekaar hai.
9. **Result (browser).** Har verdict gate paar karte hi dikhta hai, usse pehle kuch nahi. Progress "jaanch chal rahi hai (7/12)" ki tarah dikhegi. Streaming nahi hogi.

### 5.3 "Nahi mila" ka scope [owner]

| Halat | Verdict text | Kab se |
|---|---|---|
| Full text mila, judge ko diye gaye passages mein support ya ulta nahi mila | "Dekhe gaye N passages mein nahi mili (paper ke poore text mein se chune gaye)" | Stage 2 launch se |
| Sirf abstract | "Abstract mein nahi mili (poora paper nahi padha gaya)" | Stage 2 launch se |
| ~~"Paper ke poore text mein yeh baat nahi mili"~~ | **Hata diya gaya.** [owner] | Sirf tab jab section 7 ka retrieval-recall gate pass ho, aur owner ise alag se chalu kare |

**Retrieval (dono verdict texts ke liye):**
- Paper ke **har passage** ko claim ke against score kiya jaata hai, semantic (bge-m3) aur lexical (keywords, numbers, entities) dono se. Aaj per-paper ranking JS mein hoti hai; 1,600 passages par ~10–40 ms CPU lagta hai, to poora scan sasta hai.
- Judge ko dono rankings ka top-K union diya jaata hai. N wahi ginti hai jo verdict text mein dikhegi.
- Agar full text ka extraction adhura laga (pages fail hue, ya text page count ke hisaab se chhota hai), to evidence label mein "adhura text" likha jaayega.

### 5.4 Verdict gate (fail-closed, sirf Citation Audit)

Yeh gate "support" aur "overstated" dono par lagta hai. "Check nahi ho paaya" ke saath hamesha kaaran dikhega:

| Kaaran | Kab |
|---|---|
| Jaanch fail hui | Judge error, timeout, ya schema se match na karna |
| Saboot pakka nahi | Judge ka cited sentence id diye gaye passages mein nahi, ya confidence threshold se neeche |
| Aaj ka allowance khatam | Allowance reservation fail hua |
| Reference nahi mila | Reference resolve nahi hua, ya marker match nahi hua |
| **Yeh baat figure ya table par tiki lagti hai** [owner: sirf ek rule] | Sirf tab, jab claim ka koi number ya statistic paper ke **poore** text (ya abstract) mein kisi bhi roop mein na mile, yaani "related number mila hi nahi". Normalisation: 38% = 38 percent = 0.38, 1,200 = 1200. Captions ya "Fig."/"Table" ke zikr se abstain **nahi** hoga. |
| **Saboot pakka nahi (semantic ranking nahi chali)** [Claude] | Embedding fail hui, to retrieval sirf keywords se hua. Aise mein "nahi mila" ki jagah yeh dikhega. |

- **"Support" ke liye extra shart:** ek doosri, sasti judge pass check karegi ki cited sentence mein claim ka direction (badha/ghata, haan/nahi) ulta na ho. Doosri pass fail ho to "check nahi ho paaya (saboot pakka nahi)". [Claude] Section 7 ka eval batayega ki yeh zaroori hai ya nahi.
- **"Yeh verdict galat hai" flag:** har verdict par ek button hoga.
  - Default payload: verdict id, paper ID, sentence ids, aur flag ki category. Draft ka text nahi.
  - Text tabhi jaayega jab user ek alag checkbox se khud chune.
  - Owner har hafte flags review karega. [Claude]

### 5.5 Shareable report [owner]

- **Default:** report sirf browser mein rehti hai.
- **"Share karein" par:**
  - Snapshot R2 mein jaata hai. Isme claims, verdicts, exact source lines, evidence label, date aur judge version hote hain.
  - Token hashed store hota hai, aur link expire hota hai. Paper-share link wala pattern reuse hoga.
  - Default expiry 30 din hai, aur Priya kabhi bhi delete kar sakti hai. [Claude]
  - Share se pehle ek line dikhegi: "Is report mein aapka draft text hai. Link wala koi bhi ise padh sakta hai."
- Account delete hone par shared reports bhi delete hongi. Iska test account-erase suite mein jodna hoga.
- **Source lines ki seema aur license** [owner ne maanga; seema Claude ki]:
  - Har verdict ke saath paper ka license type dikhega (jaise CC BY, CC BY-NC, CC0, "publisher licence / pata nahi"), open-access metadata se.
  - CC BY / CC0: har verdict par zyaada se zyaada 2 source sentences.
  - Baaki ya pata nahi: 1 sentence, ≤40 shabd, aur DOI link.
  - Ek report mein ek paper se kul ≤300 shabd.
  - Yeh seema sirf shared report par hai. Priya ki apni screen par bhi wahi lines hain jo judge ne cite ki, usse zyaada nahi.

### 5.6 Privacy

- Draft text sirf Workers AI ke private profiles ko jaata hai.
- Public indexes ko sirf reference metadata.
- Input hamesha POST body mein jaayega. Cloudflare invocation logs mein body ya query na jaaye, yeh dashboard mein confirm karna hai (review finding OBS / F-A13).
- Concierge drafts ka eval store (section 7) product ka hissa nahi hai. Yeh owner ka private research data hai, students ki likhit consent ke saath.

**Stage 2 launch se pehle ki privacy checklist** [owner]. Har item ka pass hona launch ki shart hai:

1. **Canary-string test.**
   - Ek draft mein ek unique string daalein, jaise `SODHSETU-CANARY-<uuid>`. Us draft ka poora audit chalaayein: claim nikaalna, har citation, combined verdict, cache-hit ka dobara run, aur ek "galat verdict" flag bina text checkbox ke.
   - Phir string ko yahan dhoondhein, aur kahin nahi milni chahiye:
     - D1 (poora export);
     - R2 (sab objects, shared-report bucket ko chhodkar; share na karne par wahan bhi kuch nahi hona chahiye);
     - KV (sab namespaces ke keys aur values);
     - Workers logs / invocation logs / Logpush;
     - Sentry events;
     - AI Gateway logs.
   - Yeh test staging par CI mein chalega. Launch se pehle ek baar production par bhi chalega. Uske baad har release par staging par.
   - Shared report ke liye alag check: share se pehle string R2 mein nahi, share ke baad sirf us report ke object mein, aur delete ke baad kahin nahi.
2. **AI Gateway flags.** Audit ke har naye Workers AI call (claim nikaalna, judge, direction check, combined judge, embeddings) mein `gatewayOptions()` ho, yaani `collectLog: false` aur `skipCache: true`. Yeh `apps/api/src/platform/llm/workers-ai.ts:16` mein pehle se hai. Audit ke routes ke liye bhi wahi test likha jaaye jo `workers-ai.test.ts:43` mein hai.
3. **Sentry body scrub.** Audit ke routes ke errors mein request body, claim text aur reference list na jaayein. `monitoring/sentry.ts` ka scrub audit routes par lagta hai, iska test likha jaaye. Canary test ke dauraan jaanbujhkar ek error bhi trigger ho.
4. **Privacy copy aur version.**
   - Privacy page aur in-product copy mein Citation Audit ka hissa likha jaaye: kya jaata hai, kahan jaata hai, kya store nahi hota, aur Share karne par kya store hota hai.
   - `PRIVACY_VERSION` (`packages/shared/src/legal.ts:5`, abhi `"2026-11-draft-24"`) badhaaya jaaye, taaki users naya text dekhkar dobara sweekar karein.
   - Terms ki "uploads not shared" wali line bhi theek ho (pichhli review ka finding).
   - **Copy mein sirf wahi likha jaaye jo hamare control mein hai** [owner]. Jaise "hum aapka draft store nahi karte", "har model call par logging aur caching band hai", aur "public indexes ko sirf reference ki details jaati hain". Cloudflare apne system mein kya karta hai, us par hum guarantee nahi dete. Uske liye copy Cloudflare ke Workers AI terms ka link deti hai aur unki baat apne shabdon mein bataati hai. "Koi kabhi nahi dekh sakta" jaisi line nahi likhi jaayegi.

## 6. Constraints

- Ek developer, Cloudflare free ya low-cost plan, aur aaj ka stack.
- Pichhli architecture review (`reports/Sodhsetu architecture review.md`, 6 Dec 2026; repo ke `docs/` mein jodna hai) ke yeh findings is feature se pehle ya iske saath theek hone chahiye:
  - aborted ya timed-out call ko 0 tokens ginna (F-A6/AI4): audit allowance mein atomic reservation chahiye;
  - OpenAlex ka shared budget (S4);
  - `oa_chunks` ka D1 mein bina retention badhna (S1/D3): OA ingest ka cache R2 mein ho, ya eviction ke saath;
  - global AI spend ceiling (S3).

## 7. Accuracy measurement aur launch gates

### 7.1 Sets [owner]

- **Tuning set:** prompt, thresholds, top-K aur figure/table detection isi par tune honge. ~150–200 jodiyan. [Claude]
- **Gate set:** tuning mein kabhi nahi dekha jaayega.
  - **≥120 gold-unsupported:** woh jodiyan jinka label "ulta" ya "nahi mila" hai, chahe synthetic hon ya asli. Hard gate ka denominator yahi hai.
  - ≥80 overstated [Claude]
  - **~100 support** [owner], false-alarm gate ke liye
  - Kul ~300 (v4.1). Hard aur false-alarm ka evidence split (7.3) ise **~520** kar deta hai.

**Shabdon ka matlab** (v3 mein "asli" do arthon mein use hua tha):
- **gold-unsupported** = label ke hisaab se support nahi karta.
- **asli** = synthetic nahi, kisi asli draft ya published paper se aaya.

**Asli unsupported claims ke sources** [owner: wapas jode]:
1. Concierge drafts (consent ke saath). [anumaan] 5 drafts se ~10–20 milenge.
2. Published papers mein mile citation errors:
   - quotation-error / citation-accuracy studies ke examples;
   - errata aur corrections jo galat citation theek karte hain;
   - PubPeer threads, aur peer-review comments jahan galat citation bataya gaya.
3. Owner ke network ke aur PhD students ke drafts, consent ke saath.

Har asli jodi ka source trace eval store mein ho.
- **Retrieval-recall ke liye extra label:** har support, overstated aur ulta jodi par gold evidence sentence(s) mark honge, yaani woh line jo verdict saabit karti hai.
- Har jodi par label ho: full text ya abstract, synthetic ya asli, aur field.
- Labelling: owner, judge output dekhe bina. 50 claims par doosra insaan (PhD/postdoc) alag se label karega. Cohen's kappa har class ke liye report hoga. [owner]

### 7.2 Feasibility pilot (gate set banane se pehle) [owner]

- Tuning set mein **60 gold-unsupported** jodiyan label karke judge chalaayein. Saath mein coverage aur false-alarm bhi naapein, kyunki support jodiyan bhi tuning set mein hain.
- **Faisla** [owner]:

| 60 gold-unsupported mein galat "support" | Faisla |
|---|---|
| **≤1** | **Go:** gate set ka labelling shuru karein |
| **2** | **Judge sudhaarein:** prompt, threshold ya direction check badlein, phir tuning set par dobara pilot |
| **≥3** | **Ruko:** gate set na banaayein. Approach par dobara sochein: judge model, retrieval, ya verdict set. |

- Coverage ya false-alarm pilot mein gate se kaafi bahar hon (coverage >35%, false-alarm >25%), to bhi "judge sudhaarein". [Claude: seema]
- Pilot ke numbers sirf disha batate hain, launch ke liye nahi gine jaayenge.

### 7.3 Gates (95% Clopper-Pearson)

| Gate | Kya ginte hain | Seema | Pass ka matlab | Fail par |
|---|---|---|---|---|
| **Hard**, `full_text` aur `abstract` alag [owner] | Gold-unsupported (ulta ya nahi-mila) ko "support" bolna. Denominator: **us stratum ki saari gold-unsupported jodiyan, synthetic + asli**. Asli-only number alag (7.4). | har stratum mein upper bound ≤5% | har stratum mein 120 mein ≤1 (4.56%) ya 200 mein ≤3 (4.32%) | full_text fail → launch nahi, route band. abstract fail → abstract par "support"/"overstated" nahi dikhaaye jaate, "check nahi ho paaya" dikhta hai. [Claude] |
| **False alarm**, `full_text` aur `abstract` alag [owner] | Support wali jodi ko "ulta", "nahi mila" ya "overstated" bolna. "Check nahi ho paaya" alarm nahi gina jaata, woh coverage mein hai. | har stratum mein point ≤15%, **public** | har stratum mein ~100 support par ≤15 | Owner ka faisla, number public |

**Split ka nateeja** [Claude ka hisaab]: har stratum ko apne ≥120 gold-unsupported aur ~100 support chahiye. Isliye gate set ~300 se badhkar **~520** ho jaata hai (2×120 + 2×100 + 80 overstated), aur labelling ka andaaza (7.5) usi anupaat mein badhega, lagbhag **~100–150 ghante**. Abstract jodiyan sasti hain (3–4 min), isliye badhotri doguni se kam hai.
| **Soft** [owner] | Overstated ko "support" bolna | upper bound ≤10% | 80 mein ≤2 (8.74%) | Owner ka faisla, number public |
| **Coverage** [owner] | OA full text wale claims mein "check nahi ho paaya" ki dar | point ≤25% | Figure/table abstain alag gina jaayega, aur uska hissa saath mein report hoga [Claude] | Owner ka faisla |
| **Retrieval recall** [owner ne gate maanga; seema Claude ki] | Gold evidence sentence un top-K passages mein tha jo judge ko diye gaye | lower bound ≥95% | 150 mein ≤2 miss (95.27%) ya 200 mein ≤3 (95.68%) | "Poore text mein nahi mili" wala verdict band rahega. Baaki launch par asar nahi. |

### 7.4 Synthetic-heavy gate [owner]

**Haqeeqat:** stage 2 launch par gold-unsupported class lagbhag pakka synthetic-heavy hogi. Andaaza: 120 mein ~15 asli aur ~105 synthetic, yaani **~88% synthetic**. [owner ka andaaza; Claude sehmat]

Agar kisi gate class mein synthetic hissa **>30%** ho [Claude: threshold], to:
- **Stage 2 "beta" label ke saath launch hoga.** Yeh pakka hai, vikalp nahi. "Beta" feature par aur public accuracy page par likha jaayega.
- Gate number ke saath **sirf-asli number** bhi chhapega. Asli jodiyan kam hongi, isliye woh number kamzor dikhega, aur use waise hi dikhaya jaayega.
- In-product **"Yeh verdict galat hai" flag** chalu rahega (section 5.4), aur flags ki weekly ginti accuracy page par dikhegi.
- Beta label tab hatega jab har gate class mein synthetic hissa ≤30% ho, aur asli-only hard gate bhi ≤5% upper bound par pass ho (≥120 asli gold-unsupported chahiye).

**Public accuracy page par kaisa dikhega** (misaal, asli number baad mein aayenge):

> **Galat "support" (hard gate), beta**
> - Saare test claims: 120 mein 1 galat · 95% upper bound **4.6%** · inme 105 banaye gaye (synthetic) aur 15 asli drafts ya papers se
> - Sirf asli claims: 15 mein 0 galat · 95% upper bound **21.8%** · *asli claims abhi kam hain, isliye yeh number abhi pakka nahi*
> - Pichhle hafte users ne 3 verdicts ko "galat" flag kiya

Har eval report mein har class ka synthetic hissa likha jaayega, chahe threshold paar ho ya nahi.

**Beta hatane ka raasta** [owner]:
- Target: **~65 asli drafts** (v4.1 ka hisaab galat tha; sudhaar neeche).
  - 5 concierge drafts se ~10–20 asli unsupported ka andaaza **2–4 per draft** banta hai, 1.9 nahi.
  - Lekin har asli unsupported gate set mein nahi jaata. Kuch tuning split mein jaate hain, aur kuch consent, gold-sentence ya label agreement ki kami se drop hote hain. [anumaan] ~half gate-usable rahenge, yaani **~1–2 gate-usable per draft**.
  - 120 asli gold-unsupported ke liye isse ~60–120 drafts bante hain. ~65 neeche wala, optimistic hissa hai.
  - Hard gate ab full_text aur abstract ke liye alag hai (7.3), aur har stratum ko apne 120 chahiye. Dono strata mein asli-only gate ke liye drafts ka target isse kaafi zyaada hoga.
  - Stage 1 ka naap (`errors_found`, `errors_in_oa_full_text`) is dar ko asli number se badlega, aur tab target dobara likha jaayega. [Claude]
- Source: Stage 2 mein opt-in **"Draft donate karein"**.
  - Yeh ek alag checkbox hai, default off, aur har audit par alag.
  - Saath mein consent text hoga: kya jaata hai (draft, reference list, verdicts), kahan jaata hai (private eval bucket, product se alag), kaun dekhta hai (sirf owner aur doosra labeller), kitne din rehta hai, aur kaise wapas liya jaaye.
  - Consent ka version store hoga, aur user kabhi bhi donation wapas le sakta hai.
  - Goal 4 ("server par draft ka kuch store nahi hota") ka yeh doosra, saaf likha apvaad hai, Share ke alawa.
  - Canary test mein ek alag case: donate off ho to string kahin nahi milni chahiye, aur donate on ho to sirf eval bucket mein.

**Accuracy page par precision kaise dikhe** [owner]:
- Gate set mein unsupported jodiyan jaanbujhkar zyaada hain, isliye wahan precision ("jab system ne 'galat' kaha, kitni baar sach mein galat tha") asli use se kahin zyaada dikhega. Owner ka misaal: gate set par ~92%, asli prevalence par ~51%.
- Isliye page par **gate set ka raw precision nahi dikhaya jaayega**. Do mein se ek hoga:
  - (a) precision ko asli prevalence par reweight karke dikhaya jaaye, jahan prevalence concierge aur donated drafts se naapi gayi ho, uski CI ke saath; ya
  - (b) sirf recall (galat citations mein se kitne pakde) aur false-alarm (sahi citations par kitne alarm) dikhaaye jaayein.
- Jab tak asli prevalence ka naap kam se kam ~30 drafts par na ho, (b) hi chalega. [Claude: 30]

### 7.5 Labelling ka ghanta-andaaza [Claude, anumaan]

| Kaam | Jodiyan | Per jodi | Ghante |
|---|---|---|---|
| Full-text jodi: paper mein jagah dhoondhna, verdict, gold sentence | ~370 | 8–12 min | 49–74 |
| Abstract-only jodi | ~110 | 3–4 min | 6–7 |
| Synthetic negatives banana | ~130 (gate ~105 + tuning ~25) | 3 min | 6–7 |
| Asli citation errors published sources se dhoondhna | ~20–30 | 15–20 min | 5–10 |
| Doosra labeller (50 claims) | 50 | 8–12 min | 7–10 (doosre insaan ke) |
| **Owner kul** (gate ~300 + tuning ~180) | | | **~65–100 ghante** |

Matlab part-time mein 4–6 hafte. Isi liye feasibility pilot (7.2) pehle hai, aur pilot mein sirf ~60 gold-unsupported plus kuch support jodiyan lagti hain (~12–15 ghante).

### 7.6 Eval ka kharch (pichhle "<$0.50" ke andaaze ka sudhaar)

- Blended dar: pichhli review ke andaaze ~$0.42 per 1M tokens (≈ $0.011 per 1k neurons) [anumaan].
- Har jodi ~4k tokens (judge + direction check), combined judge alag.
- **Gate set ka ek run:** ~300 × 4k ≈ 1.2–1.4M tokens ≈ **$0.50–0.60**.
- **Tuning:** ~200 × 4k × ~20 iterations ≈ 16M tokens ≈ **~$7**, ek baar.
- **Weekly gate run:** saal mein ~$30.
- Kharch chhota hai. Asli kharch labelling ke ghante hain (7.5).
- Eval chalane ki jagah: concierge drafts kabhi repo ya GitHub CI mein nahi jaayenge. Woh private R2 eval bucket mein rahenge, aur owner ka admin job hafte mein ek baar Worker se chalega. Repo mein sirf aggregated numbers jaayenge.

## 8. Growth metrics (stage 2) [owner ne maange; definitions Claude ki]

| Metric | Definition | Kyun |
|---|---|---|
| **Activation** | Naye user ka pehla audit poora ho, aur kam se kam 1 non-support verdict mile | "Aha" pal |
| **Fix rate** | Non-support verdicts mein se kitne par user ne "theek kiya" dabaya, ya dobara audit mein verdict badla | Asli value |
| **14-din repeat** | 14 din ke andar doosra audit | Retention |
| **Share rate** | Audits mein se kitne share hue | Supervisor tak pahunch |
| **Share → signup** | Shared report dekhne wale visitors mein se signups | Viral loop |
| **Wrong-verdict flag rate** | Flags / dikhaye gaye verdicts, verdict type ke hisaab se | Trust ka live signal |
| **Abstain rate** | "Check nahi ho paaya", kaaran ke hisaab se | Coverage ka live signal |

Targets owner pehle 20 drafts ke baad tay karega. Server sirf counts store karta hai, text nahi.

## 9. Cost aur limits (andaaza)

- Ek citation ≈ 4k tokens. 12 citations ≈ 45–50k, plus combined judge.
- **Audit ka apna allowance, chat ke 60k se alag, aur citations/din mein ginaa jaayega, tokens mein nahi.** [owner] User ko yeh samajh aata hai: "aaj 30 mein se 18 citations jaanche".
  - Stage 1 ke citations-per-draft naap se per-audit cap tay hogi (~p90, section 5.2). Daily allowance cap ka ek multiple hoga, jaise 2 × cap, taaki ek din mein ek draft aur uska sudhara hua dobara run ho sake. [Claude: multiple]
  - Cache hit (browser mein) allowance se nahi katega.
  - Andar se har citation ke tokens ab bhi naape jaayenge, global AI ceiling (S3) aur cost dashboard ke liye. Stage 2 ke pehle 20 drafts ke naap se tokens-per-citation confirm hoga.
  - Tab tak testing ke liye: 15 citations per audit aur 30 citations/din per user. [Claude]
- **Global daily ceiling: Citation Audit ke liye $5/din Workers AI kharch** [owner ne number maanga; Claude ka number]. Yeh ~12M tokens hai, yaani ~3,000 citations/din (~4k tokens/citation aur ~$0.42/M ke andaaze par). Ceiling chhoone par naye audit "check nahi ho paaya (aaj ki seema poori)" dikhayenge, aur owner ko alert jaayega. Number ek switch hai, deploy ke bina badla ja sakta hai.
- Combined verdict (multi-citation claim) ek alag citation nahi gina jaayega. [Claude]
- Allowance atomic reservation se katega, har citation se pehle. Abort ya timeout par anumaanit tokens kaate jaayenge, 0 nahi.

## 10. Debuggability

- Har citation request ka trace id ho. Trace mein ho: resolve ka result, evidence label, retrieval ke numbers (passages, N, extraction poora ya nahi), judge ka raw output, gate ka faisla aur kaaran.
- Trace browser mein report ke saath lautta hai.
- Server sirf counts aur gate ke faisle log karta hai, text nahi.

## 11. Owner ke khule sawaal

- Per-audit cap aur citations/din (Stage 1 ke naap ke baad).
- Growth metrics ke targets (20 drafts ke baad).
- "Poore text mein nahi mili" verdict kab chalu ho (retrieval-recall gate pass hone ke baad).

## 12. Builder par chhoda gaya

- UI layout aur copy (upar diye verdict texts ko chhodkar).
- Claim nikaalne aur judge ke prompts aur models. Shart: writer aur judge alag model families se hon.
- Top-K, score aur confidence thresholds, aur figure/table detection rules. Yeh tuning set par tune honge.
- Reference parsing ke edge cases (et al., 2021a).
- OA ingest cache ki jagah (R2, ya eviction ke saath D1).
- Browser ingest-status polling ka tareeka.
