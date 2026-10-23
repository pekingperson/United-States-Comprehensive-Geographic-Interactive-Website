const assert = require("node:assert/strict");
const { existsSync, readFileSync, statSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const P = require("../assets/census-race-projections.js");
const H = require("../assets/census-race-history.js");
const root = path.join(__dirname, "../data/census-projections");
const manifest = JSON.parse(readFileSync(path.join(root, "manifest.json")));
const source = readFileSync(require.resolve("../assets/census-race-projections.js"), "utf8");
const geoid = "16000US0677000";

function fixture() {
  const row = (year, race, hispanic, whiteNonHispanic) => ({ year, total: 10000,
    ...Object.fromEntries(P.KEYS.map((key, index) => [key, race[index]])), hispanic, whiteNonHispanic });
  const records = [row(2000, [6000, 500, 100, 2000, 100, 800, 500], 1800, 4500),
    row(2010, [5500, 500, 100, 2600, 100, 800, 400], 1900, 4000),
    row(2020, [4800, 500, 100, 3300, 100, 700, 500], 2000, 3600)];
  const current = { year: 2022, release: "acs2024_5yr", total: 10000,
    race: [4600, 500, 100, 3500, 100, 700, 500], moe: [60, 20, 10, 60, 10, 40, 20],
    hispanic: 2050, hispanicMoe: 40, whiteNonHispanic: 3400, whiteNonHispanicMoe: 50,
    migration: { abroad: 150, abroadMoe: 20, asiaRecent: 1500, asiaRecentMoe: 100 } };
  return { records, input: { current, national: manifest.national } };
}

function real(id) {
  const records = JSON.parse(readFileSync(path.join(__dirname, "../data/census-race-history", H.shardFor(id))))[id].records.map(H.decode);
  const shard = JSON.parse(readFileSync(path.join(root, P.shardFor(id))));
  return { records, input: { current: P.decode(shard.rows[id], manifest), national: manifest.national } };
}

test("provides exactly eight future decades with normalized nonnegative race shares", () => {
  const { records, input } = fixture();
  const result = P.build(records, input);
  assert.ok(result.available);
  assert.deepEqual(result.projections.map((value) => value.year), P.YEARS);
  for (const period of result.projections) {
    assert.equal(Math.round(period.rows.reduce((total, row) => total + row.share, 0) * 10), 1000);
    for (const row of period.rows.concat(period.ethnicity)) {
      assert.ok(row.share >= 0 && row.share <= 100);
      assert.ok(row.low <= row.share && row.high >= row.share && row.low >= 0 && row.high <= 100);
    }
    assert.ok(period.ethnicity[1].share <= period.rows[0].share);
    assert.ok(period.ethnicity[0].share + period.ethnicity[1].share <= 100.00001);
  }
  assert.match(result.projections.at(-1).uncertainty, /Very high/);
});

test("two censuses require ACS corroboration and get limited support", () => {
  const { records, input } = fixture();
  const result = P.build(records.slice(1), input);
  assert.ok(result.available);
  assert.match(result.historicalSupport, /Limited/);
  input.current.race = [5600, 500, 100, 2500, 100, 700, 500];
  input.current.hispanic = 1700;
  input.current.whiteNonHispanic = 4600;
  assert.equal(P.build(records.slice(1), input).available, false);
});

test("withholds small, missing, unstable, incompatible and redistricted histories", () => {
  const { records, input } = fixture();
  assert.equal(P.build(records.slice(2), input).available, false);
  assert.equal(P.build(records, null).available, false);
  assert.equal(P.build(records, input, { merged: true }).available, false);
  for (const level of ["140", "150", "500", "610", "620", "795"]) {
    assert.match(P.build(records, input, { geoid: `${level}00US06` }).reason, /crosswalk/);
  }
  assert.match(P.build(records, input, { release: "acs2025_5yr" }).reason, /different ACS/);
  const tiny = records.map((record) => Object.fromEntries(Object.entries(record).map(([key, value]) => [key, key === "year" ? value : value / 20])));
  assert.match(P.build(tiny, input).reason, /too small/);
  const jump = records.map((record, index) => index ? record : Object.fromEntries(Object.entries(record).map(([key, value]) => [key, key === "year" ? value : value / 2])));
  assert.match(P.build(jump, input).reason, /discontinuity/);
});

test("stationary shares and classification-only changes do not create a clear trend", () => {
  const { records, input } = fixture();
  const flat = records.map((record) => ({ ...records[2], year: record.year }));
  assert.match(P.build(flat, input).reason, /No sufficiently clear/);
  const classification = flat.map((record, index) => ({ ...record, other: 1000 - index * 150, multiple: 200 + index * 150 }));
  assert.equal(P.build(classification, input).available, false);
  const whiteRecoding = flat.map((record, index) => ({ ...record,
    white: record.white - index * 500, multiple: record.multiple + index * 500 }));
  const recodedInput = structuredClone(input);
  recodedInput.current.race[0] -= 900;
  recodedInput.current.race[6] += 900;
  assert.equal(P.build(whiteRecoding, recodedInput).available, false);
});

test("exponential projections use annualized log count growth, not gains divided by today's larger count", () => {
  const records = [2000, 2010, 2020].map((year, index) => ({ year, asian: 1000 * 2 ** index }));
  const current = { year: 2022 };
  const count = 1000 * 2 ** 2.2;
  assert.ok(Math.abs(P.annualGrowthRate(records, "asian") - Math.log(2) / 10) < 1e-12);
  assert.equal(P.countGrowthRate(records, "asian", count, 100, current), 0.06, "retain the 6% annual cap");
  const slower = records.map((record, index) => ({ ...record, asian: 1000 * 1.4 ** index }));
  assert.ok(Math.abs(P.countGrowthRate(slower, "asian", 1000 * 1.4 ** 2.2, 100, current) - Math.log(1.4) / 10) < 1e-12);
});

test("an ACS dip below 2020 does not erase a corroborated longer-term count trend", () => {
  const records = [{ year: 2000, asian: 2000 }, { year: 2010, asian: 3000 }, { year: 2020, asian: 5000 }];
  const current = { year: 2022 };
  assert.ok(P.countGrowthRate(records, "asian", 4400, 200, current) > 0);
  assert.equal(P.countGrowthRate(records, "asian", 2600, 200, current), 0, "a material reversal across the full interval is not extrapolated");
  assert.equal(P.countGrowthRate(records, "asian", 4400, 2300, current), 0, "large sampling error still blocks growth");
  assert.equal(P.countGrowthRate(records, "asian", 0, 0, current), 0);
  assert.equal(P.countGrowthRate(records, "asian", 4400, null, current), 0);
});

test("classification-sensitive categories retain their ACS mix instead of repeating the 2020 recoding jump", () => {
  const { records, input } = fixture();
  const recoded = records.map((record, index) => index < 2 ? record : {
    ...record, white: record.white - 1000, multiple: record.multiple + 1000
  });
  const original = P.build(records, input), shifted = P.build(recoded, input);
  assert.ok(original.available && shifted.available);
  assert.deepEqual(shifted.projections, original.projections, "historical within-pool reclassification cannot manufacture population growth");
  for (const period of shifted.projections) {
    const white = period.rows[0].share, multiple = period.rows[6].share;
    assert.ok(Math.abs(white / multiple - input.current.race[0] / input.current.race[6]) < 0.2);
  }
});

test("Peninsula and San Gabriel Valley regressions retain local growth without city-specific overrides", () => {
  for (const id of ["16000US0647486", "16000US0668252", "16000US0646870", "16000US0683332", "16000US0667042"]) {
    const { records, input } = real(id);
    const result = P.build(records, input, { geoid: id });
    assert.ok(result.available, id);
    assert.ok(result.projections.at(-1).rows[3].share > result.projections[0].rows[3].share, id);
  }
  const millbrae = real("16000US0647486");
  const result = P.build(millbrae.records, millbrae.input);
  assert.ok(result.projections[0].rows[3].share > 52, "Millbrae must not freeze Asian count growth after one ACS dip");
  const walnut = real("16000US0683332");
  assert.ok(P.build(walnut.records, walnut.input).projections.at(-1).rows[3].share > 78,
    "Walnut must not acquire an artificial plateau from recurring classification shifts");
});

test("documented examples and all entry-point cache versions match the current model", () => {
  const docs = readFileSync(path.join(__dirname, "../docs/census-race-projections.md"), "utf8");
  assert.equal(manifest.modelVersion, P.VERSION);
  for (const [id, name] of [["16000US0647486", "Millbrae"], ["16000US0646870", "Menlo Park"],
    ["16000US0683332", "Walnut"], ["16000US0667042", "San Gabriel"]]) {
    const { records, input } = real(id);
    const result = P.build(records, input, { geoid: id });
    const shares = [input.current.race[3] / input.current.total * 100,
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

test("migration is a bounded local sensitivity, never gross arrivals added as population", () => {
  const { records, input } = fixture();
  const noMigration = structuredClone(input);
  noMigration.current.migration = {};
  const ordinary = P.build(records, noMigration), destination = P.build(records, input);
  assert.equal(ordinary.migrationWeight, 0);
  assert.ok(destination.migrationWeight > 0 && destination.migrationWeight <= 0.35);
  assert.ok(destination.migrationApplied);
  const unreliable = structuredClone(input);
  unreliable.current.migration.abroadMoe = 200;
  assert.equal(P.build(records, unreliable).migrationWeight, 0);
  for (const scenario of ["mid", "low", "hi"]) {
    const factor = P.immigrationFactor(input.national, scenario, 2100, 0.35);
    assert.ok(factor >= 0.825 && factor <= 1.175);
    assert.equal(factor, P.immigrationFactor(input.national, scenario, 2060, 0.35));
  }
  const fixedNational = Object.fromEntries(["mid", "low", "hi"].map((key) => [key,
    Object.fromEntries(Array.from({ length: 38 }, (_, index) => [index + 2023, 100]))]));
  input.national = fixedNational;
  noMigration.national = fixedNational;
  assert.deepEqual(P.build(records, input).projections.map((period) => period.rows.map((row) => row.share)),
    P.build(records, noMigration).projections.map((period) => period.rows.map((row) => row.share)));
});

test("identical numbers never get different projections merely for being in California versus Ohio", () => {
  const { records, input } = fixture();
  assert.deepEqual(P.build(records, input, { geoid: "16000US0677000" }), P.build(records, input, { geoid: "16000US3912345" }));
});

test("invalid, missing and zero inputs stay distinct without changing caller data", () => {
  const { records, input } = fixture();
  const before = JSON.stringify({ records, input });
  P.build(records, input);
  assert.equal(JSON.stringify({ records, input }), before);
  const invalid = structuredClone(input);
  invalid.current.race[3] = null;
  assert.equal(P.build(records, invalid).available, false);
  assert.throws(() => P.decode(Array(27).fill(-1), manifest));
  assert.throws(() => P.decode(Array(26).fill(0), manifest));
  assert.equal(P.shardFor("../../secret"), null);
});

test("Sunnyvale uses measured counts, latest ACS and migration, not a hardcoded 60 percent target", () => {
  const { records, input } = real(geoid);
  assert.equal(records.find((record) => record.year === 2010).asian, 57320);
  assert.equal(records.find((record) => record.year === 2020).asian, 77842);
  const result = P.build(records, input, { geoid });
  assert.ok(result.available && result.migrationApplied);
  const first = result.projections[0].rows[3], last = result.projections.at(-1).rows[3];
  assert.ok(first.share > 50 && first.share < 65);
  assert.ok(last.high - last.low > first.high - first.low);
  assert.equal(input.current.migration.abroad, 2093);
  assert.equal(input.current.migration.asiaRecent, 34069);
});

test("same-origin loader deduplicates, handles missing records and retries corrupt downloads", async () => {
  const row = JSON.parse(readFileSync(path.join(root, P.shardFor(geoid)))).rows[geoid];
  let calls = 0, broken = true;
  const context = vm.createContext({ module: { exports: {} }, CensusProfileSource: { readJson: async (url) => {
    calls += 1;
    assert.ok(url.startsWith("data/census-projections/"));
    if (url.includes("manifest.json")) return manifest;
    return { version: 1, release: manifest.release, rows: { [geoid]: broken ? [0] : row } };
  } } });
  vm.runInContext(source, context);
  const api = context.module.exports;
  await assert.rejects(api.load(geoid));
  broken = false;
  const [first, second] = await Promise.all([api.load(geoid), api.load(geoid)]);
  assert.equal(first.current.total, second.current.total);
  assert.equal(calls, 3);
  assert.equal(await api.load("16000US0699999"), null);
  assert.equal(await api.load("invalid"), null);
  assert.equal(await api.load("14000US06001000100"), null);
});

test("importer preserves suppressed values, combines compatible race counts, and reads national sex/race correctly", async () => {
  const { raceInput, combine, parseNational } = await import("../scripts/generate-census-projections.mjs");
  assert.equal(combine([4, null]), null);
  assert.equal(combine([0, 0]), 0);
  assert.equal(combine([3, 4], true), 5);
  const row = raceInput((column, type) => type === "M" ? 1 : column);
  assert.equal(row[1], 16);
  assert.equal(row[4], 22);
  assert.equal(row[7], 28);
  assert.equal(row[15], 12);
  const series = {}, headers = new Map(["RACE_HISP", "SEX", "YEAR", "TOTAL_NIM"].map((name, index) => [name, index]));
  parseNational(["4", "0", "2030", "12345"], headers, series);
  parseNational(["0", "0", "2030", "99999"], headers, series);
  parseNational(["4", "1", "2030", "88888"], headers, series);
  assert.deepEqual(series, { 2030: 12345 });
});

test("every bundled input decodes and every qualifying projection respects composition constraints", () => {
  let count = 0, eligible = 0;
  const byLevel = {};
  assert.ok(P.validNational(manifest.national));
  for (const file of manifest.files) {
    assert.ok(statSync(path.join(root, file)).size < 2_000_000);
    const shard = JSON.parse(readFileSync(path.join(root, file)));
    const historyFile = JSON.parse(readFileSync(path.join(__dirname, "../data/census-race-history", file)));
    for (const [id, row] of Object.entries(shard.rows)) {
      assert.equal(P.shardFor(id), file);
      const current = P.decode(row, manifest);
      const records = historyFile[id].records.map(H.decode);
      const result = P.build(records, { current, national: manifest.national }, { geoid: id });
      count += 1;
      if (!result.available) continue;
      eligible += 1;
      byLevel[id.slice(0, 3)] = (byLevel[id.slice(0, 3)] || 0) + 1;
      for (const period of result.projections) {
        assert.equal(Math.round(period.rows.reduce((sum, row) => sum + row.share, 0) * 10), 1000, id);
        for (const value of period.rows.concat(period.ethnicity)) {
          assert.ok(Number.isFinite(value.share) && value.share >= 0 && value.share <= 100, `${id} ${period.year}`);
          assert.ok(value.low <= value.share && value.high >= value.share, `${id} ${period.year} ${value.label}`);
        }
        assert.ok(period.ethnicity[1].share <= period.rows[0].share, `${id} non-Hispanic White exceeds White`);
        assert.ok(period.ethnicity[0].share + period.ethnicity[1].share <= 100.00001, `${id} ethnicity exceeds total`);
      }
    }
  }
  assert.equal(count, manifest.profileCount);
  assert.ok(eligible > 10000);
  assert.ok(byLevel["160"] > 1000 && byLevel["060"] > 1000 && byLevel["050"] > 1000);
  console.log(`Projection coverage: ${eligible}/${count} input geographies; ${JSON.stringify(byLevel)}`);
});
