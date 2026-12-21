const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { gunzipSync } = require("node:zlib");
const path = require("node:path");
const mixed = require("../assets/race-combinations.js");
const history = require("../assets/census-race-history.js");
const manifest = require("../data/race-combinations/manifest.json");
const root = path.join(__dirname, "../data/race-combinations");
const read = name => JSON.parse(gunzipSync(readFileSync(path.join(root, name))));
const national = read("010/us.json.gz")["01000US"];
const records = require("../data/census-race-history/010/us.json")["01000US"].records.map(history.decode);
const census = records.find(r => r.year === 2020);
const sum = (rows, key) => rows.reduce((s, r) => s + r[key], 0);

test("2000, 2010 and 2020 have 57 mutually exclusive combinations with the correct denominators", () => {
  assert.equal(new Set(mixed.labels).size, 57);
  assert.deepEqual(mixed.labels.slice(0, 3), ["White and Black", "White and American Indian / Alaska Native", "White and Asian"]);
  assert.equal(mixed.labels[15], "White, Black, American Indian / Alaska Native");
  assert.equal(mixed.labels.at(-1).split(", ").length, 6);
  for (const year of [2000, 2010, 2020]) {
    const record = records.find(r => r.year === year);
    const { rows } = mixed.breakdown(national, record);
    assert.equal(sum(rows, "count"), record.multiple);
    assert.ok(Math.abs(sum(rows, "within") - 100) < 1e-8);
    assert.ok(Math.abs(sum(rows, "share") - record.multiple * 100 / record.total) < 1e-8);
    assert.ok(rows.every((r, index) => !index || r.count <= rows[index - 1].count));
  }
  const { rows } = mixed.breakdown(national, census);
  assert.equal(census.multiple, 33848943);
  assert.equal(rows.find(r => r.label === "White and Black").count, 3070341);
  assert.equal(rows.find(r => r.label === "White and Asian").count, 2691465);
});

test("only the 2020 distribution splits a projection, independent of ACS", () => {
  const a = mixed.breakdown(national, census, 12.3);
  const b = mixed.breakdown({ 2020: national[2020] }, census, 12.3);
  assert.deepEqual(a, b);
  assert.ok(Math.abs(sum(a.rows, "share") - 12.3) < 1e-9);
  assert.match(mixed.control(null, {}, {}, false), /2020 mix applied/);
});

test("ACS uses nine separate published groups and never substitutes for a missing census", () => {
  const result = mixed.breakdown(national, null);
  assert.equal(result.total, 334922499);
  assert.equal(sum(result.rows, "count"), result.multiple);
  assert.equal(result.rows.length, 9);
  assert.equal(mixed.acsLabels[5], "Black and Some other race");
  assert.equal(mixed.breakdown(national, { year: 1990 }), null);
  assert.equal(mixed.control({ year: 1990 }, null, {}, false), "");
  assert.equal(mixed.control(null, null, { detail: { release: { id: "acs2023_5yr" } } }, false), "");
  assert.equal(mixed.breakdown(national, { ...census, multiple: 1 }), null);
  assert.equal(mixed.breakdown({ 2020: [1, 2] }, census), null);
  assert.deepEqual(mixed.breakdown({ 2020: Array(57).fill(0) }, { ...census, multiple: 0 }).rows, []);
});

test("every published shard can be found by its ID and has the expected records", () => {
  const coverage = {};
  for (const file of manifest.files) {
    const rows = read(file);
    for (const [id, data] of Object.entries(rows)) {
      assert.equal(mixed.pathFor(id), file, id);
      for (const [year, counts] of Object.entries(data)) {
        const key = id.slice(0, 3) + ":" + year;
        coverage[key] = (coverage[key] || 0) + 1;
        assert.equal(counts.length, year === "acs" ? 11 : 57);
        assert.ok(counts.every(n => Number.isSafeInteger(n) && n >= 0), id);
        if (year === "acs") {
          assert.equal(counts.slice(2).reduce((a, b) => a + b, 0), counts[1]);
          assert.ok(counts[1] <= counts[0]);
        }
      }
    }
  }
  assert.deepEqual(coverage, manifest.coverage);
  assert.deepEqual(manifest.inconsistent, {});
  assert.deepEqual(manifest.unmatched, {});
  const archive = require("../data/census-race-history/manifest.json");
  for (const [key, count] of Object.entries(archive.coverage)) {
    if (/:(2000|2010|2020)$/.test(key)) assert.equal(coverage[key], count, key);
  }
});

test("on-demand loads handle gzip, automatic decompression, failed requests and merged urban areas", async t => {
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async url => {
    attempts++;
    if (attempts === 1) return new Response("", { status: 503 });
    const file = url.split("?")[0].split("race-combinations/")[1];
    if (!manifest.files.includes(file)) return new Response("", { status: 404 });
    const bytes = readFileSync(path.join(root, file));
    return new Response(attempts % 2 ? gunzipSync(bytes) : bytes);
  });
  await assert.rejects(mixed.load("01000US"));
  assert.deepEqual(await mixed.load("01000US"), national);
  assert.deepEqual(await mixed.load("01000US"), national);
  assert.equal(attempts, 2);
  assert.equal(await mixed.load("N0667000MISSION"), null);
  for (const area of require("../data/urban-areas.json").areas.filter(item => item.isMergedUrbanArea)) {
    const data = await mixed.mergedACS(area.componentGeoids);
    const group = mixed.breakdown(data, null);
    assert.ok(group && Math.abs(group.total - area.metrics.population) <= 1, area.name);
  }
  assert.equal(await mixed.mergedACS(["40000US63217", "40000USXYZ00"]), null);
});
