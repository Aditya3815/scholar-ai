# Golden sets (27 Nov 2026)

| File | Size | What it measures | Needs network |
|---|---|---|---|
| `queries.json` | 200 | search: known item in top 5, relevant-in-top-5 (term proxy), off-topic gets no papers | yes (record once) |
| `references.json` | 100 | verifier precision and recall of "problem" (year_mismatch, not_found) | yes (record once) |
| `answer-intent.json` | 60 | the guard around the intent `answer` | no, runs in `npm test` |

The Understand sets (`docs/eval/understand/`) stay as they are; their recorded run predates the intent `answer`, so a re-record is pending.
nDCG@10 needs graded relevance from pooled human judgements; it comes after the first live run (the term proxy is only a floor).
Tests: `apps/api/src/understand/golden-sets.test.ts`.

## First live run of references.json (27 Nov 2026)

Against the deployed verifier, 100 references: clean 29/30 verified (the miss: the GAN paper, answered "a similar title exists: Conditional GAN"), tolerated 10/10 verified, three or more years off 10/10 flagged, fake 20/20 not found, reprints 9/10 verified. DOI-only: 4/10 verified, 6 wrongly called "a different paper" (capital letters in the DOI defeated the DOI-only check; fixed). Books: 4/10 find the right record, the rest are not in Crossref/OpenAlex or match an older edition (not a verifier bug, shown as mismatch/not found).

## First live run of queries.json: the search as it is today (30 Nov 2026)

Production `GET /api/v1/search?limit=20` (the word order, the meaning rerank is off), 175 of the 200 queries; the 25 `off_topic` ones test the router (Understand), not the search, and are not part of this run. 0 errors. Reproduce: fetch each query with `rerank=compare` and read `results` (ids in the `measure.words` order); the checks are the ones in `about` of queries.json.

| Group | n | Result |
|---|---|---|
| known_item, title as written | 30 | expected DOI in the top 5: 26 (87%). Missed: BERT (q004), GAN (q012), GLOBOCAN 2020 (q016), Shannon 1948 (q017); these are the DOI forms that sources spell differently or list under a reprint, not a rank problem: none of the four is found beyond rank 5 either |
| known_item, "Author year words" | 10 | in the top 5: 8. Missed: q031 (Vaswani) and q038 (Kingma) |
| known_item, together | 40 | 34 in the top 5 (85%), 29 in first place (72.5%) |
| topical_en | 40 | 40/40 have at least 3 relevant (term proxy) in the top 5; mean 5.00 of 5 |
| hinglish | 30 | 24/30 have at least 3 of 5; mean 4.17 |
| indian_topic | 25 | 24/25 have at least 3 of 5; mean 4.72 (q196 "Shodhganga thesis on rural banking" finds fewer than 5 papers) |
| typos | 25 | 10/25 have at least 3 of 5; mean 2.52. The sources do not forgive a misspelt word (q127, q137, q140 find nothing relevant) |
| hindi | 15 | 0/15 have at least 3 of 5; 13 of 15 have none. A Devanagari query sent to the sources as it is finds papers that do not hold the English terms |

What this says, and what it does not:
- The search API takes the words as written. In the chat the Understand step rewrites a Hindi or misspelt question into English search words first (the "typos" and "hindi" rows measure the API without that step), so these two rows are the floor, and a run of the same groups through the chat is the number that matters for them. It needs the chat's stream, so it is its own recording.
- The relevance proxy counts a paper when its title or abstract holds a term. It is a floor and saturates for English topics (40/40); graded judgements (nDCG@10) are still to come, see the semantic rerank section above.
