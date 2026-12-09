# Labelled record format (Stage 1 se pilot tak ek hi format)

Code: `apps/api/src/audit/record.ts`. Test: `apps/api/src/audit/record.test.ts`. Is file ka misaal test mein padha aur jaancha jaata hai, to yeh doc aur code alag nahi ho sakte.

**Ek line = ek record = ek (claim, cited paper) jodi.** File ka naam `*.jsonl`, har line ek JSON object. Bhari hui files sirf `AUDIT_EVAL_DIR` mein rehti hain, repo mein kabhi nahi. Is file ka misaal poora banaya hua hai.

## Fields

| Field | Matlab |
|---|---|
| `id` | file mein unique. Repeat hone par doosri line error hai |
| `split` | `tuning` (prompt aur thresholds isi par tune hote hain) ya `gate` (tune mein kabhi nahi dekha jaata) |
| `source` | `concierge` (Stage 1), `published` (chhapi hui galat citation), `synthetic` (banayi hui), `donated` (Stage 2 mein user ne di) |
| `field` | jaise `cs`, `biology`, `economics` |
| `claim` | draft ke sentence ka woh hissa jo is citation par tika hai, bina badle |
| `paper.doi` / `title` / `year` / `license` | paper ki pehchaan. `license`: `cc-by`, `cc0`, `cc-by-nc`, ya `null` agar pata nahi |
| `paper.evidence` | `full_text` ya `abstract`: jo padha gaya |
| `paper.abstract` | abstract ka text |
| `paper.pages` | `full_text` mein `[{page, text}]`, kam se kam ek. `abstract` mein khaali `[]` |
| `label` | `support`, `overstated`, `ulta`, `nahi_mila` |
| `goldQuotes` | paper se exact copy ki hui line(on), jo label saabit karti hai. `support`, `overstated`, `ulta` mein kam se kam ek. `nahi_mila` mein khaali, kyunki "nahi hai" saabit karne wali koi line nahi hoti |
| `overstatedDiff` | `{paper, draft}` tab aur sirf tab jab `label` `overstated` ho, jaise `{"paper": "mice", "draft": "humans"}` |
| `figureTable` | `true` sirf tab jab claim ka number paper ke text mein kisi roop mein na mile |
| `adversarial` | `null`, ya `injection`, `negation_flip`, `near_number`, `hedge_dropped`, `population_swap`. Aisi record kabhi `support` label nahi hoti |
| `labeller` | kisne label kiya |
| `consentVersion` | `concierge` ke liye `citation-audit-stage1-…`, `donated` ke liye `citation-audit-donate-…`. `published` aur `synthetic` ke liye koi bhi non-empty string |

## Jaanch ke niyam

- `goldQuotes` ki har line paper ke pages ya abstract ka hissa honi chahiye. Line breaks aur repeated spaces ka farak nahi gina jaata.
- Koi unknown field error hai, taaki typo se label chupchaap gir na jaye.
- Ek kharab line baaki lines ko nahi rokti. `readAuditRecords` har kharab line ka number deta hai aur achhi lines rakhta hai.
- **Error message mein record ka text kabhi nahi hota**, sirf field ka naam aur rule. Isliye pilot report aur logs student ke sentence se bachte hain.

## Misaal (poora banaya hua text)

```json
{"id":"example-1","split":"tuning","source":"synthetic","field":"biology","claim":"The compound lowers plaque burden in mice.","paper":{"doi":"10.0000/example","title":"A made-up paper","year":2020,"license":"cc-by","evidence":"full_text","abstract":"A made-up abstract.","pages":[{"page":1,"text":"Mice that received the compound showed a 38% lower plaque burden after twelve weeks. The effect was not tested in humans."}]},"label":"support","goldQuotes":["showed a 38% lower plaque burden"],"overstatedDiff":null,"figureTable":false,"adversarial":null,"labeller":"owner","consentVersion":"synthetic"}
```
