# Citation Audit: Stage 1 (concierge test)

Design: `docs/superpowers/specs/2026-12-06-citation-audit-design.md`, section 5.1. Plan: `docs/superpowers/plans/2026-12-06-citation-audit.md`, Part 1.

Stage 1 mein **koi code nahi** hai. Owner 5 PhD scholars ke drafts ke citations haath se jaanchta hai. Maqsad hai yeh naapna ki Stage 2 (paste + open-access-only) banane layak hai ya nahi.

## Files

| File | Kya hai |
|---|---|
| `recruit.md` | WhatsApp / email recruiting message |
| `consent.md` | Sahmati form (version `citation-audit-stage1-v1`), grievance line ke saath |
| `check-template.md` | Har citation ki haath se jaanch ke kadam |
| `measure.csv` | Har student ki ek row (header hi commit hai; asli data private folder mein) |
| `record-format.md` | Accuracy set ke JSONL record ka format (Task 1.2) |

**Data kahan rahega:** bhari hui `measure.csv`, bhare templates aur drafts sirf `AUDIT_EVAL_DIR` (owner ka private folder) mein. Repo mein sirf khaali templates hain.

## Kaise chalana hai

1. `recruit.md` se 5 scholars dhoondhein. Field mein vividhta ho to achha hai.
2. Har ek se `consent.md` par sahmati lein, email ya signature se. Accuracy-set wala tick alag se poochhein.
3. Paragraph(s) aur reference list lein.
4. Har citation par `check-template.md` bharein.
5. Student ko report dein. 30–45 min ki call mein poochhein: kya theek kiya, kaunsa label confuse kiya, draft dene mein kitni jhijhak thi (1–5).
6. Us student ki ek row `measure.csv` (private copy) mein bharein.

### `measure.csv` columns

| Column | Matlab |
|---|---|
| `student_id` | S01…S05 |
| `field` | jaise CS, biology, economics |
| `draft_citations` | draft mein kul citations |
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

Teeno shartein zaroori hain:

1. **Asli galti:** 5 mein se kam se kam 3 students ki row mein `errors_found ≥ 1` ho.
2. **Jhijhak badi na ho:** `draft_hesitation_1to5` ka median ≤ 3. [Claude ki seema]
3. **Coverage outcome se:** `sum(errors_in_oa_full_text) / sum(errors_found) ≥ 0.50`.
   - Agar yeh 0.50 se kam hai to Stage 3 (PDF mode) ko pehle laane par dobara sochein.
   - Saath mein `sum(errors_abstract_only_catchable) / sum(errors_found)` bhi report karein.

## Stage 1 se nikalne wale numbers (Stage 2 mein bhare jaayenge)

- **Per-audit cap** = `draft_citations` ka p90, upar round kiya (ceil). 5 rows par p90 lagbhag sabse bade se doosra wala hota hai, isliye ise ek kachcha andaaza maanein.
- **Citations/din** = 2 × cap (spec 9).
- **Asli unsupported per draft** = `sum(errors_found) / 5`. Is se beta hatane ke liye drafts ka target dobara likhein (spec 7.4).
- **Figure/table ka hissa** = `sum(figure_table_claims) / sum(draft_citations)`.

## Stage 1 pass hone ke baad

Pilot ki labelling shuru hoti hai: ~60 gold-unsupported, ~15 adversarial aur kuch support jodiyan (plan Part 2 ka checkpoint). Pass nahi hua to design par wapas jaayein.
