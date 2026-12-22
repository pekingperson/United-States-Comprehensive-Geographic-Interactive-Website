const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { gunzipSync } = require("node:zlib");
const path = require("node:path");
const history = require("../assets/census-race-history.js");
const forecasts = require("../assets/census-race-projections.js");
const groups = require("../assets/population-groups.js");
const manifest = require("../data/population-groups/manifest.json");
const root = path.join(__dirname, "../data/population-groups");
const read = name => JSON.parse(gunzipSync(readFileSync(path.join(root, name))));
const get = geoid => read(groups.pathFor(geoid))[geoid];
const sum = counts => counts.reduce((a, b) => a + b, 0);
const sunnyvale = "16000US0677000";
const data = get(sunnyvale);
const records = require("../data/census-race-history/160/06.json")[sunnyvale].records.map(history.decode);
const projection = forecasts.build(records, { geoid: sunnyvale });
const view = (selected, source = data) => groups.breakdown(source, { records, selected, projection });

test("2020 groups move Vietnamese into East Asia and Hmong into Southeast Asia before adjusting for ethnicity", () => {
  const { rows, total } = view("2020");
  const nhShare = 77552 / 77842;
  assert.equal(total, 155805);
  assert.equal(rows[0].label, "East Asian");
  assert.equal(rows[2].label, "Southeast Asian");
  assert.ok(Math.abs(rows[0].count - (34094 - 68 + 3235) * nhShare) < 1);
  assert.ok(Math.abs(rows[2].count - (10128 + 68 - 3235) * nhShare) < 1);
  assert.equal(rows[5].count, 4181);
  assert.equal(rows[3].count + rows[5].count, 43281);
  assert.equal(rows[7].count, 25372);
  assert.equal(sum(rows.map(r => r.count)), total);
  assert.match(groups.render(view("2020")), /Hmong and Filipino.*Southeast Asian/);
});

test("selecting a census or ACS changes only the matching breakdown and reconciles percentages", () => {
  for (const p of ["2000", "2010", "2020", "current"]) {
    const output = view(p);
    assert.equal(output.rows.length, 9);
    assert.equal(output.total, p === "current" ? 154236 : records.find(r => String(r.year) === p).total);
    assert.equal(sum(output.rows.map(r => Math.round(r.share * 10))), 1000);
    assert.equal(sum(output.rows.map(r => r.count)), output.total);
  }
  assert.equal(view("2010").rows[0].count, 26142);
  assert.equal(view("current").rows[0].count, 37651);
  assert.equal(view("2020", { ...data, 2020: data[2010] }), null);
  assert.equal(view("2020", { acs: data.acs }), null);
  assert.equal(view("1940"), null);
  assert.equal(view("1990").rows[0].count, null);
});

test("all eight scenarios use census alone and preserve the projected Hispanic share", () => {
  assert.equal(projection.projections.length, 8);
  for (const p of projection.projections) {
    const period = "projection:" + p.year;
    const result = view(period);
    assert.deepEqual(view(period, { 2020: data[2020] }), result);
    assert.equal(result.rows[7].share, p.ethnicity[0].share);
    assert.ok(result.rows.every(r => r.count === null && r.share >= 0));
    assert.equal(sum(result.rows.map(r => Math.round(r.share * 10))), 1000);
    assert.ok(sum(result.rows.slice(0, 3).map(r => r.share)) <= p.rows.find(r => r.key === "asian").share + 0.2);
  }
});

test("all generated records have valid partitions and coverage matches the historical archive", () => {
  const counts = { 2000: 0, 2010: 0, 2020: 0, acs: 0 };
  for (const file of manifest.files) {
    for (const [geoid, periods] of Object.entries(read(file))) {
      if (groups.pathFor(geoid) !== file) assert.fail(geoid);
      for (const [key, cells] of Object.entries(periods)) {
        counts[key]++;
        const known = cells[0] + cells[1] + cells[2];
        if (cells.length !== 11 || !cells.every(n => n >= 0 && Number.isSafeInteger(n)) ||
            cells[9] < known || cells[9] > known + cells[8]) assert.fail(geoid + " " + key);
      }
    }
  }
  assert.deepEqual(counts, manifest.coverage);
  const archive = require("../data/census-race-history/manifest.json");
  const cities = require("../data/place-plus/index.json").cities;
  const neighborhoods = sum(cities.map(c => c.areas.length));
  for (const year of [2000, 2010, 2020]) {
    const count = sum(Object.entries(archive.coverage).filter(([key]) => key.endsWith(":" + year)).map(([, n]) => n));
    assert.equal(counts[year], count + neighborhoods);
  }
});

test("Place+ neighborhood totals match each census, and every custom urban area uses all its components", async t => {
  const area = "N0667000MISSION";
  const neighborhood = require("../data/place-plus/sf.json").profiles[area];
  for (const [year, , population] of neighborhood.records) {
    assert.equal(sum(get(area)[year].slice(0, 9)), population);
  }
  assert.equal(sum(get(area).acs.slice(0, 9)), Math.round(neighborhood.acs.B03002001));
  t.mock.method(globalThis, "fetch", async url => {
    const file = url.split("?")[0].split("population-groups/")[1];
    if (!manifest.files.includes(file)) return new Response("", { status: 404 });
    return new Response(readFileSync(path.join(root, file)));
  });
  for (const area of require("../data/urban-areas.json").areas.filter(item => item.isMergedUrbanArea)) {
    const result = await groups.mergedACS(area.componentGeoids);
    assert.ok(Math.abs(sum(result.acs.slice(0, 9)) - area.metrics.population) <= 1, area.name);
  }
  assert.equal(await groups.mergedACS(["40000US63217", "40000USXYZ00"]), null);
});

test("unpublished tract estimates account for previously released MENA counts", () => {
  for (const county of ["06075", "26163"]) {
    const tracts = read("140/" + county.slice(0, 3) + ".json.gz");
    const area = get("05000US" + county);
    const within = Object.entries(tracts).filter(([g, data]) => g.startsWith("14000US" + county) && data[2020]);
    assert.equal(sum(within.map(([,data]) => data[2020][5])), area[2020][5]);
  }
});

test("a stale result cannot replace the currently displayed census", async t => {
  const target = { isConnected: true, innerHTML: "" };
  const panel = { querySelector: () => target };
  const state = { selected: "2020", records, projection };
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ [sunnyvale]: data })));
  const pending = groups.bind(panel, sunnyvale, state, {});
  state.selected = "2010";
  await pending;
  assert.doesNotMatch(target.innerHTML, /2020 Census estimate/);
  await groups.bind(panel, sunnyvale, state, {});
  assert.match(target.innerHTML, /2010 Census estimate/);
});
