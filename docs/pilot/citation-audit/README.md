# Citation Audit: Stage 1 (concierge test)

Design: `docs/superpowers/specs/2026-12-06-citation-audit-design.md`, section 5.1. Plan: `docs/superpowers/plans/2026-12-06-citation-audit.md`, Part 1.

Stage 1 mein **koi code nahi** hai. Owner PhD scholars ke drafts ke citations haath se jaanchta hai. Maqsad hai yeh naapna ki Stage 2 (paste + open-access-only) banane layak hai ya nahi.

## Files

| File | Kya hai |
|---|---|
| `recruit.md` | WhatsApp aur email recruiting message |
| `consent.md` | Sahmati form (version `citation-audit-stage1-v1`), grievance line ke saath |
| `check-template.md` | Har citation ki haath se jaanch ke kadam, aur "student ka text kisi tool mein nahi" ka niyam |
| `measure.csv` | Har student ki ek row (sirf header commit hai; asli data private folder mein) |
| `record-format.md` | Accuracy set ke JSONL record ka format (Task 1.2) |

**Data kahan rahega:** bhari hui `measure.csv`, bhare templates aur drafts sirf `AUDIT_EVAL_DIR` (owner ka private folder) mein. Repo mein sirf khaali templates hain.

## Kaise chalana hai

1. **Recruit 7, poore karne ka target 5.** 7 isliye ki kuch drop out ho sakte hain. Mix: 3 CS/AI, aur 2 kisi doosre field se, jaise biology, social science ya economics. CS/AI mein OA full text zyaada milta hai [anumaan], isliye doosre fields ke bina coverage ka number zyaada achha dikhega.
2. Har ek se `consent.md` par sahmati lein, email ya signature se. Supervisor/lab data wala aur accuracy-set wala tick alag se poochhein.
3. Literature review ke 2–3 paragraph lein, jinme kam se kam 12 citations hon, aur reference list. Poore draft ke citations ki ginti bhi poochhein.
4. Har citation par `check-template.md` bharein. **Student ka text kisi tool mein nahi daalna hai.**
5. Student ko report dein. 30–45 min ki call mein poochhein: kya theek kiya, kaunsa label confuse kiya, draft dene mein kitni jhijhak thi (1–5).
6. Us student ki ek row `measure.csv` (private copy) mein bharein.

### `measure.csv` columns (15)

| Column | Matlab |
|---|---|
| `student_id` | S01…S07 |
| `field` | jaise CS, AI, biology, economics |
| `draft_citations` | bheje gaye 2–3 paragraphs mein citations (≥12 hone chahiye) |
| `total_draft_citations` | student ke bataaye hisaab se poore draft ya chapter mein kul citations |
| `refs_resolved` | jo references resolve hue |
| `refs_oa_full_text` | jinka legal OA full text mila |
| `errors_found` | non-support verdicts (overstated + ulta + nahi_mila) jo owner ko pakka lage |
| `errors_in_oa_full_text` | `errors_found` mein se jinka full text OA tha |
| `errors_abstract_only_catchable` | `errors_found` mein se jo sirf abstract se pakde ja sakte the |
| `figure_table_claims` | jin claims ka number paper ke text mein mila hi nahi |
| `fixed_by_student` | student ne kitne theek kiye |
| `draft_hesitation_1to5` | 1 = koi jhijhak nahi, 5 = bahut |
| `report_read_minutes` | report padhne mein laga samay |
| `confusing_labels` | kaunse labels confuse kiye (`;` se alag) |
| `consent_version` | `citation-audit-stage1-v1` |

## Stage 2 ka pass rule (spec 5.1)

Gine sirf woh students jaayenge jinhone poora kiya: report mili aur call hui. Teeno shartein zaroori hain:

1. **Asli galti:** poora karne walon mein se kam se kam 60% ki row mein `errors_found ≥ 1` ho (5 mein se 3).
2. **Jhijhak badi na ho:** `draft_hesitation_1to5` ka median ≤ 3. [Claude ki seema]
3. **Coverage outcome se:** `sum(errors_in_oa_full_text) / sum(errors_found) ≥ 0.50`.
   - **Agar `sum(errors_found) < 10` hai, to rule 3 "inconclusive" hai, pass ya fail nahi.** Itne kam errors par anupaat bharosemand nahi hota. Tab ya to aur drafts lein (7 tak), ya owner faisla karke likhe ki kyun aage badh rahe hain.
   - Ratio 0.50 se kam ho (aur errors ≥10) to Stage 3 (PDF mode) ko pehle laane par dobara sochein.
   - Saath mein `sum(errors_abstract_only_catchable) / sum(errors_found)` bhi report karein.

## Stage 1 se nikalne wale numbers (Stage 2 mein bhare jaayenge)

- **Per-audit cap** = `total_draft_citations` ka **nearest-rank p90**: values ko chhote se bade sort karein, aur rank `ceil(0.9 × n)` wali value lein. 5 rows par yeh sabse badi value hoti hai.
  - **Jab tak kam se kam 20 drafts ka data na ho, cap ki upari seema 40 hai:** `cap = min(40, p90)`. Isse ek bade draft ki wajah se cap bahut bada nahi hoga.
- **Citations/din** = 2 × cap (spec 9).
- **Asli unsupported per draft** = `sum(errors_found) / (poora karne wale students)`. Is se beta hatane ke liye drafts ka target dobara likhein (spec 7.4).
- **Figure/table ka hissa** = `sum(figure_table_claims) / sum(draft_citations)`.

## Stage 1 pass hone ke baad

Pilot ki labelling shuru hoti hai: ~60 gold-unsupported, ~15 adversarial aur kuch support jodiyan (plan Part 2 ka checkpoint). Pass nahi hua to design par wapas jaayein.
