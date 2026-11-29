// nDCG@10 of the word order and the meaning order over the pooled, graded papers of ndcg-judgements.json.  node docs/eval/golden/ndcg.mjs
import { readFileSync } from "node:fs";
const file = new URL("./ndcg-judgements.json", import.meta.url);
const { queries } = JSON.parse(readFileSync(file, "utf8"));
const dcg = (gs) => gs.reduce((s, g, i) => s + (2 ** g - 1) / Math.log2(i + 2), 0);
const rows = Object.entries(queries).map(([id, q]) => {
  const g = [...q.grades].map(Number);
  const at = (list) => list.split(",").map((i) => g[Number(i)]);
  const ideal = dcg([...g].sort((a, b) => b - a).slice(0, 10)) || 1;
  const w = at(q.words), m = at(q.meaning);
  return { id, group: q.group, w: dcg(w) / ideal, m: dcg(m) / ideal, p5w: w.slice(0, 5).filter((v) => v >= 2).length, p5m: m.slice(0, 5).filter((v) => v >= 2).length };
});
const mean = (a, k) => (a.reduce((s, r) => s + r[k], 0) / a.length).toFixed(3);
for (const group of [...new Set(rows.map((r) => r.group)), "all"]) {
  const a = group === "all" ? rows : rows.filter((r) => r.group === group);
  const win = a.filter((r) => r.m - r.w > 0.005).length, lose = a.filter((r) => r.w - r.m > 0.005).length;
  console.log(`${group.padEnd(9)} n=${String(a.length).padStart(2)}  nDCG@10 words ${mean(a, "w")} meaning ${mean(a, "m")}  relevant(>=2) in top 5: ${(a.reduce((s, r) => s + r.p5w, 0) / a.length).toFixed(2)} -> ${(a.reduce((s, r) => s + r.p5m, 0) / a.length).toFixed(2)}  better ${win}, worse ${lose}`);
}
