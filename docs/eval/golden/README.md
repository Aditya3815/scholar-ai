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

Reading: the meaning moves the top 5 in about four queries of five, and the term proxy shows no gain. The proxy is a floor and saturates for English topics, so the graded judgements below are the better ruler, and they say otherwise.

## nDCG@10 with graded judgements (30 Nov 2026)

30 queries (10 topical_en, 10 hinglish, 5 hindi, 5 typos); the top 10 of the word order and of the meaning order were pooled and graded 0 to 3 (`ndcg-judgements.json`), then `node docs/eval/golden/ndcg.mjs`. **The grades were given by Claude (an AI), from the title and the start of the abstract, without knowing which order a paper came from. They are not a person's judgements**: spot-check about 20 queries before relying on them for a decision.

| Group | n | nDCG@10 words | nDCG@10 meaning | relevant (grade 2 or 3) in top 5 | better / worse |
|---|---|---|---|---|---|
| topical_en | 10 | 0.881 | 0.908 | 4.80 -> 4.80 | 5 / 4 |
| hinglish | 10 | 0.812 | 0.890 | 3.40 -> 3.70 | 7 / 1 |
| hindi | 5 | 0.398 | 0.374 | 1.20 -> 1.40 | 2 / 1 |
| typos | 5 | 0.659 | 0.748 | 1.00 -> 1.20 | 4 / 0 |
| all | 30 | 0.740 | 0.786 | 3.10 -> 3.27 | 18 / 6 (6 equal) |

Reading: the meaning order is better on average (+0.046) and in 18 queries against 6; the gain is largest where the words help least (hinglish +0.078, typos +0.089) and small for English topics. Hindi (5 queries) is noise: for 2 of the 5 no paper of the top 10 is relevant in either order, because the sources do not find Hindi-language papers on those topics (a retrieval problem, which a rerank cannot fix). Limits: 30 queries, an AI judge, a pool of the top 10 only. A sign test on 18 against 6 gives p of about 0.02, but treat it as a strong hint, not a proof.

**Decision (30 Nov 2026, the owner): SEARCH_SEMANTIC is on** (`wrangler.jsonc`, vars); a person's spot-check of the judgements is still to do, and the switch is one line to turn off again. Two things to watch now it is on: the list the page shows first (the sources' word order) is replaced by the meaning order when the search ends, so a result can move once (about 0.6 s later, 1.5 s at worst); and each search spends one embedding call of about 25 short texts.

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
