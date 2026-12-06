# Citation Audit ("Kya mera citation sach bolta hai?"): design

Date: 6 Dec 2026 · Status: owner ke faisle shaamil, approval baaki · Language: Hinglish

## 1. Intent (kyun)

Priya, IIT/NIT mein PhD ka pehla saal, 2 hafte mein supervisor ko literature review ka draft deti hai. Draft mein 12 jagah likha hai "X ne yeh dikhaya [citation]". Sodhsetu batata hai ki 12 mein se kaunse citations us baat ko support nahi karte. Har verdict ke saath paper ki woh exact line dikhti hai jis par verdict tika hai. Priya supervisor ke pakadne se pehle galti sudhaar leti hai.

Kendra: **bharosemand verdict**. Speed aur kam mehnat uske baad aate hain.
Sabse bura error: galat "support karta hai". Isse Priya galat citation ko sahi maan legi.

## 2. Goals

1. Paste kiye gaye paragraph(s) aur reference list ke har citation ke liye ek verdict:
   - **Support karta hai**
   - **Aapne paper se zyaada kaha hai (overstated).** Farak saath mein bataya jaaye, jaise "paper: association · aapka text: causes" ya "paper: mice · aapka text: humans".
   - **Paper ka result ulta hai**
   - **Nahi mila**, scope ke saath (section 5.3 dekhein)
   - **Check nahi ho paaya**
   - Ek claim par kai citations hon (`[3–5]`) to har paper ka verdict alag se diya jaaye. Saath mein claim ke upar ek **combined line** ho: "milkar support karte hain", "milkar bhi poora support nahi karte", ya "kuch check nahi ho paaye".
2. Har verdict ke saath:
   - exact source sentence(s), aur
   - **kya padha gaya**: full text, sirf abstract, ya reference resolve nahi hua.
3. Judge **fail-closed** ho. Error, timeout, quota khatam, ya low confidence par verdict "check nahi ho paaya" hoga. Kabhi bhi "support" nahi.
4. User ke chunne par ek **shareable report**, jaise supervisor ke liye.
5. Launch se pehle ek **naapa hua accuracy number** (section 7), jo public kiya ja sake.

## 3. Non-goals (is version mein nahi)

- PDF upload mode, local-first mode, aur Zotero import. Yeh stage 3 ke liye hain, aur alag design banega.
- Shared "findings ledger" (Approach 3).
- Hindi ya Hinglish draft. Mera anumaan hai ki draft English mein hote hain, aur concierge test se yeh confirm karenge.
- .docx ya LaTeX upload. Is version mein sirf paste.
- Citation ko theek karne ka sujhaav ya naya paper dhoondhna. Sirf jaanch hogi.

## 4. Anti-goals (kaam kare tab bhi failure)

- Koi bhi path jahan judge fail ho aur verdict "support" dikhe.
- Abstract-only padhkar "paper mein nahi hai" kehna.
- Priya ka draft text kisi public index, Gemini ya third party tak jaana.
- Aisa system jise ek developer debug na kar sake. Har verdict ka trace ek jagah dikhna chahiye (section 8).

## 5. Decisions

### 5.1 Rollout order (owner ka faisla)

**Stage 1: concierge test, 5 PhD students.** Code nahi likha jaayega. Owner har student ka paragraph aur reference list leta hai, aaj ke tools (Check references, Ask a paper, open-access full text) se haath se jaanchta hai, aur verdict report student ko deta hai.

Kya naapna hai:
- kitne citations sach mein galat nikle;
- student ne kitne theek kiye;
- kya woh unpublished draft paste karne ko taiyaar tha;
- report padhne mein kitna samay laga;
- kaunsa verdict label confuse karta hai.

Stage 2 tabhi shuru hoga jab kam se kam 3/5 students ko asli galti mili ho, aur unhone draft dene mein jhijhak na dikhayi ho. Yeh threshold mera prastaav hai. Owner chahe to badal sakta hai.

Consent lekar, in drafts ke citation pairs labelled set (section 7) ka seed bhi banenge.

**Stage 2: paste + open-access-only.** Is document ka baaki hissa isi ke baare mein hai.

**Stage 3: local-first PDF mode.** Baad mein, alag design ke saath.

### 5.2 Flow (stage 2)

1. **Input.** Priya ek ya zyaada paragraph paste karti hai, aur alag box mein reference list.
   - Numbered citations (`[3]`, `[3–5]`) aur author-year (`(Sharma et al., 2021)`) dono support honge.
   - Ek baar mein kitne citations jaanche jaayenge, iski limit section 9 mein hai.
2. **Marker → reference matching.**
   - Numbered style mein list ke number se match hoga.
   - Author-year mein pehle author ke surname aur saal se match hoga.
   - Koi marker match na ho, ya ek se zyaada references par fit baithe: us citation ka verdict "check nahi ho paaya (reference match nahi hua)" hoga, aur UI Priya se sahi reference chunne ko kahega. Model se andaza nahi lagwaya jaayega.
3. **Reference resolve.** Aaj ka Check references path (`apps/api/src/references/`) reuse hoga: Crossref aur OpenAlex se DOI aur metadata. Retracted paper par alag badge lagega.
4. **Claim nikaalna.** Private model (Workers AI) paragraph ko claim units mein todta hai, aur har unit ke saath uske markers jode jaate hain.
   - Claim ka text **Priya ke sentence ka exact span** hoga.
   - Model sirf span ki boundaries chunta hai. Paraphrase nahi karta, taaki Priya apna hi sentence dekhe.
5. **Evidence laana.**
   - Open-access full text aaj ke OA ingest path se aayega, jo ek baar fetch hokar sabke liye kaam aata hai.
   - Full text na mile to sirf abstract use hoga.
   - Public sources ko sirf reference ka metadata jaayega (DOI, title, authors). Priya ka paragraph kabhi nahi.
6. **Retrieval** (section 5.3).
7. **Judge.** Har (claim, citation) jodi ke liye ek private judge call. Judge sirf diye gaye passages ke sentence numbers cite kar sakta hai, jaisa aaj hota hai. Output hoga: verdict (support / overstated / ulta / nahi mila), cited sentence ids, confidence, aur overstated ke liye farak (paper ka shabd → aapka shabd).
   - **Kai citations wale claim ka combined verdict.** Har paper ke support karne wale sentences ek saath judge ko diye jaayein, aur woh poochhe ki "kya yeh milkar poora claim support karte hain?". Agar kisi bhi paper ka verdict "check nahi ho paaya" ho, to combined line "kuch check nahi ho paaye" hogi, kabhi "milkar support" nahi.
   - **Verdict cache.** Ek hi claim dobara chalaane par tokens bachane ke liye cache ho. Key: (claim ka text, paper id, evidence text ka version). Owner ka faisla. Claude ki call:
     - Cache server-side KV mein ho, key `HMAC(user_id, claim text)` + paper id + text version ho, taaki key se kisi ka text pata na chale aur cache users ke beech share na ho.
     - Value mein sirf verdict, sentence ids aur judge version ho. Claim ya draft ka text nahi.
     - TTL 30 din. Judge ya model badle to cache invalidate ho.
8. **Verdict gate** (section 5.4), phir result screen ya report.

### 5.3 "Nahi mila" ka scope (owner ka jod a)

"Nahi mila" teen alag verdict texts mein aata hai:

| Halat | Verdict text |
|---|---|
| Full text mila, **retrieval poora**, aur judge ko kahin support ya ulta nahi mila | "Paper ke poore text mein yeh baat nahi mili" |
| Full text mila, lekin retrieval **poora nahi** | "Dekhe gaye N passages mein nahi mili" |
| Sirf abstract | "Abstract mein nahi mili (poora paper nahi padha gaya)" |

**"Retrieval poora" ki definition.** Yeh mera prastaav hai, aur iski aakhri tuning eval se hogi. Teeno shartein zaroori hain:
- (i) Full text ka extraction poora ho. Koi page ya section fail na hua ho, aur text ki length metadata ke page count ke hisaab se theek ho.
- (ii) Paper ke **har passage** ko claim ke against score kiya gaya ho, semantic (bge-m3) aur lexical (keywords, numbers, entities) dono se. Aaj per-paper ranking JS mein hoti hai; 1,600 passages tak ~10–40 ms CPU lagta hai, to poora scan sasta hai.
- (iii) Judge ne dono rankings ke top-K union ko dekha ho, aur score ke kisi tay threshold se upar ka koi passage chhoota na ho.

Ek bhi shart toote to "Dekhe gaye N passages mein nahi mili".

### 5.4 Verdict gate (fail-closed, owner ka jod 1)

Yeh gate "support" aur "overstated" dono verdicts par lagta hai.

"Check nahi ho paaya" tab aayega jab:
- judge error de, time out ho, ya allowance khatam ho;
- judge ka output schema se match na kare;
- judge ka cited sentence id diye gaye passages mein na ho;
- confidence threshold se neeche ho;
- reference resolve na ho, ya marker match na ho.

**Streaming nahi hogi.** Verdict tabhi dikhega jab gate paar ho jaaye. Tab tak UI "jaanch chal rahi hai (7/12)" dikhayega.

**"Support" ke liye ek extra shart:** cited sentence mein claim ka direction (badha/ghata, haan/nahi) ulta na ho. Yeh ek doosri, sasti judge pass check karegi. Doosri pass fail ho to verdict "check nahi ho paaya" hoga. Yeh mera prastaav hai, aur section 7 ka eval batayega ki yeh zaroori hai ya nahi.

### 5.5 Shareable report (owner ka jod b)

- **Default:** report sirf Priya ke browser mein rehti hai, jaise aaj chats rehti hain. Server par kuch store nahi hota.
- **"Share karein" dabane par:**
  - Report ka snapshot R2 mein jaata hai, D1 mein nahi. Isme Priya ke claims, verdicts, exact source lines, evidence label, date aur model/judge version hote hain.
  - Link ka token hashed store hota hai, aur link apne aap expire ho jaata hai. Aaj ke paper-share link wala pattern reuse hoga.
  - Default expiry 30 din hai, aur Priya kabhi bhi delete kar sakti hai.
  - Share se pehle ek line dikhegi: "Is report mein aapka draft text hai. Link wala koi bhi ise padh sakta hai."
- Account delete hone par saari shared reports bhi delete hongi. Iska test account-erase suite mein jodna hoga.
- Expiry ki default value mera prastaav hai.

### 5.6 Privacy

- Draft text sirf Workers AI ke private profiles ko jaata hai. Gemini ya koi public profile kabhi nahi.
- Public indexes ko sirf reference metadata jaata hai.
- Logs mein draft ya claim text nahi jaayega. Pichhli review ka OBS finding dekhein: Cloudflare invocation logs mein request body ya query nahi jaani chahiye, isliye input POST body mein hoga, URL mein nahi.

## 6. Constraints

- Ek developer, Cloudflare free ya low-cost plan, aur aaj ka stack (Worker, D1, R2, KV, Workers AI).
- 60,000 tokens/day ka allowance. Cost ka andaaza section 9 mein hai.
- Pichhli architecture review ke yeh findings is feature se pehle ya iske saath theek karne honge:
  - judge fail-open (AI1);
  - aborted stream ko 0 tokens gina jaana (F-A6/AI4);
  - OpenAlex ka shared budget (S4);
  - `oa_chunks` ka D1 mein bina retention badhna (S1/D3).

## 7. Accuracy measurement aur launch gates (owner ke faisle)

**Do alag sets.** Ek **tuning set**, jis par prompt, thresholds aur top-K tune honge. Ek **gate set**, jo tuning mein kabhi nahi dekha jaayega aur sirf launch/deploy faisle ke liye chalega.

**Gate set ka size, aur yeh kahan se aaya:**
- **Asli unsupported claims ("ulta" + "nahi mila") ≥120.** Hard gate ka denominator yahi hai.
- **Overstated ≥80.** Yeh Claude ka andaaza hai: 80 mein ≤2 galat-support par upper bound 8.7% aata hai, jo ≤10% ke andar hai. 3 galat par 10.6% hoga, jo fail hai.
- **Support claims ~60–80.** Coverage aur false-alarm naapne ke liye.
- Is tarah gate set akela ~260–280 jodiyon ka banta hai. Tuning set alag hai, isliye kul labelling pehle ke 150–200 ke andaaze se **lagbhag doguni** hogi. Yeh owner ke faislon ka seedha nateeja hai (Claude ka hisaab).
- Har jodi par label ho ki kya padha gaya: full text ya sirf abstract.

**Sources aur synthetic hissa:**
- Sources: concierge drafts (consent ke saath), asli published papers mein mile citation errors, aur jaanbujhkar banaye gaye (synthetic) negatives.
- **Har report mein synthetic negatives ka hissa likha jaaye,** har class ke liye alag. Gate ke number ke saath yeh bhi ho ki sirf asli (non-synthetic) claims par number kya aata hai.

**Labelling:**
- Owner label karega, judge ke output dekhe bina.
- **50 claims par doosra insaan (PhD/postdoc) alag se label karega.** Cohen's kappa har class ke liye report hoga, khaas taur par overstated ke liye, kyunki wahan asahmati sabse zyaada hogi (anumaan).

**Gates (95% Clopper-Pearson, two-sided upper bound):**

| Gate | Kya ginte hain | Seema | Pass ka matlab |
|---|---|---|---|
| **Hard** | "ulta" ya "nahi mila" claims ko "support" bolna. Denominator: sirf asli unsupported claims. | ≤5% | 120 mein ≤1 galat (4.56%) ya 200 mein ≤3 (4.32%). 120 mein 2 galat (5.89%) fail hai. |
| **Soft** | Overstated claims ko "support" bolna | ≤10% | jaise 80 mein ≤2 |
| **Coverage** | Jin claims ka OA full text mila, unme "check nahi ho paaya" ki dar | ≤25% | point estimate. Claude ki call: point estimate par, CI par nahi. |

- Hard gate fail ho to launch nahi hoga, aur deploy bhi ruk jaayega.
- Soft ya coverage gate fail ho to launch owner ka faisla hai, lekin public accuracy page par number dikhaya jaayega.
- Gate set private R2 bucket mein hai, aur weekly admin job ise chalata hai (section 10a). Model, prompt ya threshold badle to gate set dobara chalega.

## 8. Debuggability

- Har check ka ek trace id ho. Trace mein ho: reference resolve ka result, evidence ka type, retrieval ke numbers (kitne passages, poora ya nahi), judge ka raw output, aur gate ka faisla.
- Trace browser mein report ke saath rehta hai. Server sirf counts aur gate ke faisle log karta hai, text nahi.

## 9. Cost aur limits (andaaza, verify karna hai)

- Ek judge call lagbhag 3k tokens (pichhli review ka andaaza). Direction check jodne par har citation ~4k tokens.
- 12 citations ≈ 45–50k tokens. Multi-citation claims ka combined judge isme thoda aur jodega.
- **Audit ka apna allowance hoga, chat ke 60k se alag (owner ka faisla).** Daily limit abhi tay nahi hai:
  - Stage 2 ke pehle 20 asli drafts par tokens naape jaayenge, har draft ke total tokens, citations ki ginti aur cache hit rate ke saath.
  - Phir owner daily limit tay karega.
  - Tab tak, Claude ki call: internal testing ke liye 100k tokens/din per user, aur ek global daily ceiling ho (review finding S3).
- Jaanch ki unit ek citation hogi, taaki allowance beech mein khatam ho to baaki citations "check nahi ho paaya (aaj ka allowance khatam)" dikhayein, na ki koi verdict.
- Allowance ek atomic reservation se kaatna hoga, call se pehle reserve. Abort ya timeout par anumaanit tokens kaate jaayein, 0 nahi (review finding F-A6).

## 10. Owner ke kholne wale sawaal

- Audit ki daily limit. Pehle 20 drafts ke naap ke baad tay hogi.

## 10a. Builder check ke baad liye gaye faisle (Claude ki calls; owner inhe padhte waqt jaanch le)

- **Pichhli review kahan hai:** finding IDs (AI1, AI4, F-A6, S1, S4, D3, OBS) `reports/Sodhsetu architecture review.md` se hain. Woh 6 Dec 2026 ki review hai aur abhi repo mein nahi hai, owner use `docs/` mein jod de. **AI1 ka matlab yahan sirf yeh hai ki audit path fail-closed ho.** Chat ka judge fail-open rahe ya nahi, woh alag faisla hai.
- **Abstract-only "support" ki ijazat hai.** Uske saath "sirf abstract padha gaya" label lagega.
- **Retracted paper:** verdict kabhi saada "Support karta hai" nahi dikhega. Use laal "Support karta hai, lekin yeh paper retracted hai" dikhaya jaayega, aur report mein upar rakha jaayega.
- **Ek audit ki limit:** 15 citations. Isse zyaada hon to Priya chune ki pehle kaunse jaanchne hain.
- **Eval data:** concierge drafts **kabhi repo mein commit nahi honge** aur GitHub CI se nahi guzrenge.
  - Woh ek private R2 eval bucket mein rahenge.
  - Eval owner ka admin job hafte mein ek baar Worker se chalayega. Repo mein sirf aggregated numbers jaayenge.
  - Stage 1 ke consent text mein yahi likha jaayega.
  - Ek run ka andaaza: ~0.6–0.8M tokens, yaani <$0.50.
- **Sync ya job:** audit ek Workflow job ki tarah chalega, kyunki OA ingest ka intezaar ho sakta hai. UI har verdict aate hi (gate ke baad) dikhayegi.

## 11. Builder par chhoda gaya

- UI layout aur copy (verdict labels ke upar diye texts ko chhodkar).
- Claim nikaalne ka prompt aur model, aur judge ka model. Shart yeh ki writer aur judge alag model families se hon, jaisa aaj hai.
- Top-K, score thresholds aur confidence threshold. Yeh section 7 ke eval par tune honge.
- Reference parsing ka edge cases handling (et al., suffix letters jaise 2021a).
- OA full text ko kahan cache karna hai (R2 ya D1), bas D1 mein bina retention badhna nahi chahiye.
