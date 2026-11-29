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

## Semantic rerank measurement (30 Nov 2026)

How: production, `GET /api/v1/search?rerank=compare` on 175 queries of `queries.json` (off_topic left out: it is the router's test, not the rerank's). Each answer carries the paper ids in the words' order and in the meaning's order **from the same papers**, so no source noise sits between the two. 0 errors.

| Group | n | Top 5 changed | Relevant in top 5 (term proxy), words → meaning | Notes |
|---|---|---|---|---|
| known_item | 40 | 34 | in top 5: 34 → 34; first place: 29 → 29 | one paper up (q002 2→1), one down (q005 1→2); 6 not found by either |
| topical_en | 40 | 35 | 5.00 → 5.00 | the proxy is at its ceiling: it cannot tell the two orders apart |
| hinglish | 30 | 26 | 4.17 → 4.30 | 3 queries better, 0 worse |
| hindi | 15 | 13 | 0.13 → 0.07 | the proxy has English terms, so it is nearly blind for Devanagari titles |
| typos | 25 | 23 | 2.52 → 2.36 | 3 better, 7 worse |
| indian_topic | 25 | 21 | 4.72 → 4.72 | no change |

Cost: the embedding call took 0.6 s on average, 1.5 s at the 95th percentile (never hit the 4 s limit).

Reading: the meaning moves the top 5 in about four queries of five, but nothing measured improves, and typo queries lose slightly (the embedder reads a misspelt word as another word). The term proxy is a floor and is saturated for English topics, so "no gain" here is partly the ruler's blindness. **Decision: SEARCH_SEMANTIC stays off.** To switch it on we need graded judgements (nDCG@10) for about 40 of these queries, especially hinglish and hindi, where the words cannot help at all; `rerank=compare` gives the two orders to judge, so the next step is human grading, not more code.
