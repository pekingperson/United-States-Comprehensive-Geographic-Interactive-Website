const assert = require("node:assert/strict");
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const P = require("../assets/census-race-projections.js");
const H = require("../assets/census-race-history.js");
const root = path.join(__dirname, "../data/census-projections");
const manifest = JSON.parse(readFileSync(path.join(root, "manifest.json")));
const geoid = "16000US0677000";

function fixture() {
  const row = (year, race, hispanic, whiteNonHispanic) => ({ year, source: `sf${year}`, total: 10000,
    ...Object.fromEntries(P.KEYS.map((key, index) => [key, race[index]])), hispanic, whiteNonHispanic });
  return [row(2000, [6000, 500, 100, 2000, 100, 800, 500], 1800, 4500),
    row(2010, [5500, 500, 100, 2600, 100, 800, 400], 1900, 4000),
    row(2020, [4800, 500, 100, 3300, 100, 700, 500], 2000, 3600)];
}
function real(id) {
  const shard = JSON.parse(readFileSync(path.join(__dirname, "../data/census-race-history", H.shardFor(id))));
  return shard[id].records.map(H.decode);
}

function scale(record, factor) {
  return Object.fromEntries(Object.entries(record).map(([key, value]) =>
    [key, key === "year" || key === "source" ? value : value * factor]));
}

test("starts in 2020 and uses annualized census count growth across both decades", () => {
  const result = P.build(fixture());
  assert.ok(result.available);
  assert.deepEqual(result.censusYears, [2000, 2010, 2020]);
  assert.match(result.historicalSupport, /Moderate/);
  assert.deepEqual(result.projections.map((p) => p.year), [2030, 2040, 2050, 2060, 2070, 2080, 2090, 2100]);
  const asianRate = (0.7 * Math.log(3300 / 2600) + 0.3 * Math.log(2600 / 2000)) / 10;
  assert.ok(Math.abs(result.asianTrend.annualRate - asianRate) < 1e-12);
  const poolRate = (0.7 * Math.log(6000 / 6700) + 0.3 * Math.log(6700 / 7300)) / 10;
  const asianShare = (years) => {
    const count = 3300 * Math.exp(asianRate * years);
    return 100 * count / (count + 6000 * Math.exp(poolRate * years) + 700);
  };
  for (const period of result.projections) {
    const elapsed = period.year - 2020;
    const central = asianShare(35 * (1 - Math.exp(-elapsed / 35)));
    const fast = asianShare(1.5 * 65 * (1 - Math.exp(-elapsed / 65)));
    const asian = period.rows[3];
    assert.ok(Math.abs(asian.share - central) < 0.1);
    assert.equal(asian.low, 33 - 0.05 * elapsed);
    assert.ok(Math.abs(asian.high - fast - 0.05 * elapsed) < 1e-10);
  }
});

test("two censuses alone can qualify with limited historical support", () => {
  const records = fixture().slice(1);
  const result = P.build(records);
  assert.ok(result.available);
  assert.deepEqual(result.censusYears, [2010, 2020]);
  assert.match(result.historicalSupport, /Limited historical support/);
  assert.equal(result.asianTrend.annualRate, Math.log(3300 / 2600) / 10);
  assert.deepEqual(P.build(records.map((r) => ({ ...r, source: "mcdc" + r.year }))), result);
});

test("ACS estimates, margins and migration cannot change eligibility, shares or ranges", () => {
  const records = fixture();
  const expected = P.build(records, { geoid });
  const estimate = { ...records[2], year: 2024, source: "acs2024_5yr", asian: 100, white: 8000 };
  const input = [estimate, ...records.toReversed(), { ...estimate, year: 2020 }];
  const copy = structuredClone(input);
  const supplied = { geoid, release: "acs2024_5yr", current: { ...estimate, moe: [9999],
    migration: { abroad: 10000, asiaRecent: 8000 } }, national: { high: 500 } };
  assert.deepEqual(P.build(input, supplied), expected);
  assert.deepEqual(input, copy);
  assert.equal(P.build([records[1], { ...estimate, year: 2020 }], supplied).available, false);
  assert.equal(P.build([records[2], { ...estimate, year: 2010 }], supplied).available, false);
  assert.equal(P.load, undefined);
});

test("withholds small, missing, unstable, incompatible and redistricted histories", () => {
  const records = fixture();
  for (const invalid of [[], records.slice(2), records.slice(0, 2), [records[0], records[2]],
    records.concat(records[1]), [records[1], { ...records[2], source: "sf2010" }]]) {
    assert.equal(P.build(invalid).available, false);
  }
  assert.equal(P.build(records, { merged: true }).available, false);
  for (const level of ["140", "150", "500", "610", "620", "795"]) {
    assert.match(P.build(records, { geoid: `${level}00US06` }).reason, /crosswalk/);
  }
  assert.match(P.build(records.map((r) => scale(r, 0.05))).reason, /below 1,000/);
  assert.match(P.build([scale(records[0], 0.5), ...records.slice(1)]).reason, /discontinuity/);
  assert.match(P.build([records[1], scale(records[2], 0.5)]).reason, /discontinuity/);
});

test("missing or invalid counts are distinct from genuine zeros", () => {
  const records = fixture();
  for (const patch of [{ asian: null }, { total: 0 }, { total: 9999 }, { asian: 0.2 },
    { whiteNonHispanic: 5000 }, { hispanic: -1 }, { hispanic: 8000 }, { hispanic: null }]) {
    assert.equal(P.build([records[1], { ...records[2], ...patch }]).available, false);
  }
  const zero = records.map((r) => ({ ...r, native: 0, black: 600 }));
  assert.ok(P.build(zero).available);
  for (const period of P.build(zero).projections) assert.equal(period.rows[2].share, 0);
});

test("flat shares, reversals and changes within the classification pool cannot qualify alone", () => {
  const records = fixture();
  const flat = records.map(({ year, source }) => ({ ...records[2], year, source }));
  assert.match(P.build(flat).reason, /No sufficiently clear/);
  const recoded = flat.map((r, i) => ({ ...r, white: r.white - i * 500, multiple: r.multiple + i * 500 }));
  assert.match(P.build(recoded).reason, /No sufficiently clear/);
  assert.match(P.build([flat[0], records[1], records[2]]).reason, /No sufficiently clear/);
  assert.equal(P.supportedTrend([{ asian: 1000, total: 5000 }, { asian: 1200, total: 7000 }], "asian"), false);
});

test("growth caps, tiny groups and a zero in 2000 use only supported intervals", () => {
  const rate = (counts) => P.countGrowthRate(counts.map((asian, i) => ({ year: 2000 + i * 10, asian })), "asian");
  assert.equal(rate([1000, 2000, 4000]), 0.06);
  assert.equal(rate([4000, 2000, 1000]), -0.06);
  assert.equal(rate([1000, 2000, 99]), 0);
  assert.equal(rate([1000, 99, 2000]), 0);
  assert.equal(rate([0, 1000, 1400]), Math.log(1.4) / 10);
});

test("White, Other and Multiracial shares preserve their 2020 mix within rounding", () => {
  const records = fixture();
  for (const { rows } of P.build(records).projections) {
    const pool = [rows[0], rows[5], rows[6]];
    const total = pool.reduce((sum, r) => sum + r.share, 0);
    for (const row of pool) assert.ok(Math.abs(row.share - total * records[2][row.key] / 6000) < 0.2);
  }
});

test("the same history produces identical results in California and Ohio", () => {
  const records = real(geoid);
  const result = P.build(records, { geoid });
  assert.deepEqual(result, P.build(records, { geoid: "16000US3900000" }));
  assert.deepEqual(result.asianTrend.history.slice(-2).map((r) => r.count), [57320, 77842]);
  assert.equal(result.projections[0].rows[3].share, 57.8);
  assert.equal(P.build(real("16000US0665028")).projections[0].rows[3].share, 39.1);
});

test("documented examples and all entry-point cache versions match the current model", () => {
  const docs = readFileSync(path.join(__dirname, "../docs/census-race-projections.md"), "utf8");
  assert.equal(manifest.modelVersion, P.VERSION);
  assert.ok(docs.includes(P.VERSION));
  for (const [id, name] of [["16000US0665028", "San Bruno"], [geoid, "Sunnyvale"],
    ["16000US0647486", "Millbrae"], ["16000US0646870", "Menlo Park"],
    ["16000US0683332", "Walnut"], ["16000US0667042", "San Gabriel"]]) {
    const records = real(id);
    const result = P.build(records, { geoid: id });
    const base = records.find((r) => r.year === 2020);
    const shares = [base.asian / base.total * 100,
      ...result.projections.filter((period) => [2030, 2050, 2100].includes(period.year)).map((period) => period.rows[3].share)];
    assert.ok(docs.includes(`| ${name}, CA | ${shares.map((value) => `${value.toFixed(1)}%`).join(" | ")} |`), name);
  }
  const entryPoints = ["index.html", "political-map.html", "nonpolitical-map.html"];
  if (existsSync(path.join(__dirname, "../urban-projects-map.html"))) entryPoints.push("urban-projects-map.html");
  for (const file of entryPoints) {
    const html = readFileSync(path.join(__dirname, "..", file), "utf8");
    assert.ok(html.includes(`assets/census-race-projections.js?v=${P.VERSION}`), file);
    assert.ok(html.includes(`assets/app.js?v=${P.VERSION}`), file);
  }
});

test("recalculating all eligible census histories reproduces the published coverage and valid ranges", async () => {
  const { recalculate } = await import("../scripts/generate-census-projections.mjs");
  const summary = await recalculate((id, result) => {
    assert.deepEqual(result.projections.map((period) => period.year), P.YEARS, id);
    for (const period of result.projections) {
      assert.equal(period.rows.length, 7, id);
      assert.equal(period.ethnicity.length, 2, id);
      assert.equal(Math.round(period.rows.reduce((sum, row) => sum + row.share, 0) * 10), 1000, id);
      for (const row of period.rows.concat(period.ethnicity)) {
        assert.ok(0 <= row.low && row.low <= row.share && row.share <= row.high && row.high <= 100, id);
      }
      assert.ok(period.ethnicity[1].share <= period.rows[0].share, id);
      assert.ok(period.ethnicity[0].share + period.ethnicity[1].share <= 100.00001, id);
    }
  });
  assert.deepEqual(summary, manifest);
  assert.ok(summary.twoCensuses > 0 && summary.eligible > summary.twoCensuses);
  assert.ok(summary.byLevel["160"] > 1000 && summary.byLevel["060"] > 1000 && summary.byLevel["050"] > 1000);
});
