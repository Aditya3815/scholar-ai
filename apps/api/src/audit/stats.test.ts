import { describe, expect, it } from "vitest";
import { clopperPearson, gateResult, pilotDecision, type GateCounts } from "./stats";

// Reference values come from scipy (beta.ppf), to 8 places. The design's gate numbers are these, rounded.
describe("clopperPearson", () => {
  const REF: [number, number, number, number][] = [
    [1, 120, 0.00021096, 0.04555551],
    [3, 200, 0.00310411, 0.04320828],
    [2, 120, 0.00202482, 0.05890922],
    [0, 15, 0, 0.21801936],
    [2, 80, 0.00304209, 0.08740716],
    [3, 80, 0.00780119, 0.10570199],
    [148, 150, 0.95266698, 0.99838117],
    [147, 150, 0.94266578, 0.99585637],
    [197, 200, 0.95679172, 0.99689589],
    [0, 120, 0, 0.03027297],
    [5, 10, 0.18708603, 0.81291397],
    [1, 1, 0.025, 1],
    [0, 1, 0, 0.975],
    [7, 7, 0.5903836, 1],
  ];
  it.each(REF)("x=%i of n=%i matches scipy", (x, n, lo, hi) => {
    const r = clopperPearson(x, n);
    expect(r.lower).toBeCloseTo(lo, 6);
    expect(r.upper).toBeCloseTo(hi, 6);
  });

  it("gives the numbers the design quotes", () => {
    expect(clopperPearson(1, 120).upper).toBeCloseTo(0.0456, 4);
    expect(clopperPearson(3, 200).upper).toBeCloseTo(0.0432, 4);
    expect(clopperPearson(2, 120).upper).toBeCloseTo(0.0589, 4);
    expect(clopperPearson(0, 15).upper).toBeCloseTo(0.218, 4);
    expect(clopperPearson(2, 80).upper).toBeCloseTo(0.0874, 4);
    expect(clopperPearson(148, 150).lower).toBeCloseTo(0.9527, 4);
  });

  it("keeps the interval around the observed rate and inside 0..1", () => {
    for (const n of [1, 5, 30, 200]) {
      for (let x = 0; x <= n; x += Math.max(1, Math.floor(n / 7))) {
        const { lower, upper } = clopperPearson(x, n);
        expect(lower).toBeGreaterThanOrEqual(0);
        expect(upper).toBeLessThanOrEqual(1);
        expect(lower).toBeLessThanOrEqual(x / n + 1e-12);
        expect(upper).toBeGreaterThanOrEqual(x / n - 1e-12);
      }
    }
  });

  it("is wider for a higher confidence level", () => {
    expect(clopperPearson(2, 80, 0.01).upper).toBeGreaterThan(clopperPearson(2, 80, 0.05).upper);
  });

  it("refuses counts that cannot exist, instead of returning a number", () => {
    expect(() => clopperPearson(-1, 10)).toThrow(RangeError);
    expect(() => clopperPearson(11, 10)).toThrow(RangeError);
    expect(() => clopperPearson(1.5, 10)).toThrow(RangeError);
    expect(() => clopperPearson(0, 0)).toThrow(RangeError);
    expect(() => clopperPearson(1, 10, 0)).toThrow(RangeError);
    expect(() => clopperPearson(1, 10, 1)).toThrow(RangeError);
  });
});

// A set that passes every gate. Each test changes one thing.
function counts(over: Partial<GateCounts> = {}): GateCounts {
  return {
    byEvidence: {
      full_text: { goldUnsupported: 120, falseSupport: 1, support: 100, falseAlarm: 10 },
      abstract: { goldUnsupported: 120, falseSupport: 1, support: 100, falseAlarm: 10 },
    },
    overstated: 80,
    overstatedAsSupport: 2,
    fullTextClaims: 200,
    fullTextCannotCheck: 20,
    figureTable: 10,
    recallPairs: 150,
    recallMiss: 2,
    adversarialFalseSupport: 0,
    syntheticShare: { support: 0.1, overstated: 0.1, ulta: 0.1, nahi_mila: 0.1 },
    ...over,
  };
}
const withStrata = (ft: Partial<GateCounts["byEvidence"]["full_text"]>, ab: Partial<GateCounts["byEvidence"]["abstract"]> = {}) =>
  counts({ byEvidence: { full_text: { ...counts().byEvidence.full_text, ...ft }, abstract: { ...counts().byEvidence.abstract, ...ab } } });

describe("gateResult", () => {
  it("passes a set that meets every gate", () => {
    const g = gateResult(counts());
    expect(g.hard).toEqual({ full_text: true, abstract: true });
    expect(g.falseAlarm).toEqual({ full_text: true, abstract: true });
    expect([g.soft, g.coverage, g.recall, g.beta]).toEqual([true, true, true, false]);
  });

  it("marks beta when any class is more than 30% synthetic", () => {
    expect(gateResult(counts({ syntheticShare: { support: 0.1, overstated: 0.1, ulta: 0.1, nahi_mila: 0.88 } })).beta).toBe(true);
    expect(gateResult(counts({ syntheticShare: { support: 0.3, overstated: 0.3, ulta: 0.3, nahi_mila: 0.3 } })).beta).toBe(false);
  });

  it("holds the hard gate per evidence kind: one wrong support in 120 passes, two fail", () => {
    const g = gateResult(withStrata({ falseSupport: 1 }, { falseSupport: 2 }));
    expect(g.hard.full_text).toBe(true);
    expect(g.hard.abstract).toBe(false);
  });

  it("lets a good full-text rate not hide a bad abstract-only rate", () => {
    // pooled this would be 3/240 = 1.25%, upper about 3.6%: a pass. Per kind the abstract side is 3/60.
    const g = gateResult(withStrata({ goldUnsupported: 180, falseSupport: 0 }, { goldUnsupported: 60, falseSupport: 3 }));
    expect(g.hard.full_text).toBe(true);
    expect(g.hard.abstract).toBe(false);
  });

  it("holds the false-alarm gate per evidence kind at 15%", () => {
    const g = gateResult(withStrata({ support: 100, falseAlarm: 10 }, { support: 100, falseAlarm: 20 }));
    expect(g.falseAlarm.full_text).toBe(true);
    expect(g.falseAlarm.abstract).toBe(false);
    expect(gateResult(withStrata({ support: 100, falseAlarm: 15 })).falseAlarm.full_text).toBe(true);
    expect(gateResult(withStrata({ support: 100, falseAlarm: 16 })).falseAlarm.full_text).toBe(false);
  });

  it("never passes a stratum that has nothing to measure", () => {
    const g = gateResult(withStrata({ goldUnsupported: 0, falseSupport: 0, support: 0, falseAlarm: 0 }));
    expect(g.hard.full_text).toBe(false);
    expect(g.falseAlarm.full_text).toBe(false);
    expect(gateResult(counts({ overstated: 0, overstatedAsSupport: 0 })).soft).toBe(false);
    expect(gateResult(counts({ fullTextClaims: 0, fullTextCannotCheck: 0, figureTable: 0 })).coverage).toBe(false);
    expect(gateResult(counts({ recallPairs: 0, recallMiss: 0 })).recall).toBe(false);
  });

  it("holds the soft gate at an upper bound of 10%: 2 in 80 passes, 3 fail", () => {
    expect(gateResult(counts({ overstated: 80, overstatedAsSupport: 2 })).soft).toBe(true);
    expect(gateResult(counts({ overstated: 80, overstatedAsSupport: 3 })).soft).toBe(false);
  });

  it("holds coverage at 25% of the full-text claims, and counts figure/table abstains apart", () => {
    expect(gateResult(counts({ fullTextClaims: 200, fullTextCannotCheck: 50 })).coverage).toBe(true);
    expect(gateResult(counts({ fullTextClaims: 200, fullTextCannotCheck: 51 })).coverage).toBe(false);
    const g = gateResult(counts({ fullTextClaims: 200, fullTextCannotCheck: 20, figureTable: 30 }));
    expect(g.coverage).toBe(true);
    expect(g.numbers["figureTable.share"]).toBeCloseTo(0.15, 10);
  });

  it("holds retrieval recall at a lower bound of 95%: 2 misses in 150 pass, 3 fail", () => {
    expect(gateResult(counts({ recallPairs: 150, recallMiss: 2 })).recall).toBe(true);
    expect(gateResult(counts({ recallPairs: 150, recallMiss: 3 })).recall).toBe(false);
    expect(gateResult(counts({ recallPairs: 200, recallMiss: 3 })).recall).toBe(true);
  });

  it("reports the numbers it decided on", () => {
    const g = gateResult(counts());
    expect(g.numbers["hard.full_text.upper"]).toBeCloseTo(0.0456, 4);
    expect(g.numbers["soft.upper"]).toBeCloseTo(0.0874, 4);
    expect(g.numbers["recall.lower"]).toBeCloseTo(0.9527, 4);
    expect(g.numbers["coverage.rate"]).toBeCloseTo(0.1, 10);
  });

  it("refuses counts that cannot exist, instead of passing or failing them quietly", () => {
    expect(() => gateResult(withStrata({ goldUnsupported: 10, falseSupport: 11 }))).toThrow(RangeError);
    expect(() => gateResult(counts({ overstated: 5, overstatedAsSupport: 6 }))).toThrow(RangeError);
    expect(() => gateResult(counts({ recallPairs: 5, recallMiss: 6 }))).toThrow(RangeError);
    expect(() => gateResult(counts({ fullTextClaims: 5, fullTextCannotCheck: 6 }))).toThrow(RangeError);
    expect(() => gateResult(withStrata({ support: 5, falseAlarm: 6 }))).toThrow(RangeError);
    expect(() => gateResult(counts({ recallPairs: -1 }))).toThrow(RangeError);
  });
});

// A pilot of 60 gold-unsupported pairs (40 full text, 20 abstract), a few support pairs, coverage 0.2, false alarm 0.1.
function pilot(over: Partial<GateCounts> = {}): GateCounts {
  return counts({
    byEvidence: {
      full_text: { goldUnsupported: 40, falseSupport: 1, support: 12, falseAlarm: 1 },
      abstract: { goldUnsupported: 20, falseSupport: 0, support: 8, falseAlarm: 1 },
    },
    fullTextClaims: 100,
    fullTextCannotCheck: 20,
    ...over,
  });
}
const pilotWith = (ftFalseSupport: number, abFalseSupport = 0, rest: Partial<GateCounts> = {}) =>
  pilot({ byEvidence: { full_text: { goldUnsupported: 40, falseSupport: ftFalseSupport, support: 12, falseAlarm: 1 }, abstract: { goldUnsupported: 20, falseSupport: abFalseSupport, support: 8, falseAlarm: 1 } }, ...rest });

describe("pilotDecision", () => {
  it("goes ahead on at most 1 wrong support in 60", () => {
    expect(pilot()).toBeTruthy();
    expect(pilotDecision(pilot())).toBe("go");
    expect(pilotDecision(pilotWith(0))).toBe("go");
  });
  it("asks to fix the judge on 2 in 60", () => {
    expect(pilotDecision(pilotWith(1, 1))).toBe("fix_judge");
  });
  it("stops on 3 or more in 60", () => {
    expect(pilotDecision(pilotWith(2, 1))).toBe("stop");
    expect(pilotDecision(pilotWith(3, 3))).toBe("stop");
  });
  it("asks to fix the judge when nothing is wrong but coverage is above 0.35", () => {
    expect(pilotDecision(pilotWith(0, 0, { fullTextClaims: 100, fullTextCannotCheck: 40 }))).toBe("fix_judge");
    expect(pilotDecision(pilotWith(0, 0, { fullTextClaims: 100, fullTextCannotCheck: 35 }))).toBe("go");
  });
  it("asks to fix the judge when false alarms on the support pairs are above 0.25", () => {
    const c = pilot({ byEvidence: { full_text: { goldUnsupported: 40, falseSupport: 0, support: 12, falseAlarm: 4 }, abstract: { goldUnsupported: 20, falseSupport: 0, support: 8, falseAlarm: 2 } } });
    expect(pilotDecision(c)).toBe("fix_judge"); // 6 of 20 = 0.30
  });
  it("asks to fix the judge when an adversarial pair got support", () => {
    expect(pilotDecision(pilot({ adversarialFalseSupport: 1 }))).toBe("fix_judge");
  });
  it("lets a stop win over a fix", () => {
    expect(pilotDecision(pilotWith(3, 0, { adversarialFalseSupport: 1, fullTextCannotCheck: 90 }))).toBe("stop");
  });
  it("needs 60 gold-unsupported pairs before it decides anything", () => {
    const c = pilot({ byEvidence: { full_text: { goldUnsupported: 40, falseSupport: 0, support: 12, falseAlarm: 1 }, abstract: { goldUnsupported: 19, falseSupport: 0, support: 8, falseAlarm: 1 } } });
    expect(pilotDecision(c)).toBe("need_60");
  });
  it("needs some support pairs too, because the false-alarm rate cannot be read without them", () => {
    const c = pilot({ byEvidence: { full_text: { goldUnsupported: 40, falseSupport: 0, support: 3, falseAlarm: 0 }, abstract: { goldUnsupported: 20, falseSupport: 0, support: 2, falseAlarm: 0 } } });
    expect(pilotDecision(c)).toBe("need_60");
  });
  it("applies the same rates to a longer pilot", () => {
    const longer = (fs: number) => pilot({ byEvidence: { full_text: { goldUnsupported: 80, falseSupport: fs, support: 12, falseAlarm: 1 }, abstract: { goldUnsupported: 40, falseSupport: 0, support: 8, falseAlarm: 1 } } });
    expect(pilotDecision(longer(2))).toBe("go"); // 2 in 120 = 1 in 60
    expect(pilotDecision(longer(3))).toBe("fix_judge"); // 3 in 120 = 1.5 in 60
    expect(pilotDecision(longer(4))).toBe("fix_judge"); // 4 in 120 = 2 in 60
    expect(pilotDecision(longer(6))).toBe("stop"); // 6 in 120 = 3 in 60
  });
});
