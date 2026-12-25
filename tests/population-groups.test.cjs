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
const { rates } = read("jewish.json.gz");
const sum = counts => counts.reduce((a, b) => a + b, 0);
const sunnyvale = "16000US0677000";
const original = get(sunnyvale);
const data = groups.withJewish(original, sunnyvale, rates);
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
  // Regional MENA plus published Armenian and Azerbaijani counts, with
  // Georgian detail below the place-level publication threshold.
  assert.ok(rows[6].count >= 4181 + 258 + 33 && rows[6].count <= 4181 + 258 + 33 + 21);
  assert.equal(rows[3].count + rows[4].count + rows[6].count, 43281);
  assert.equal(rows[8].count, 25372);
  assert.equal(sum(rows.map(r => r.count)), total);
  assert.match(groups.render(view("2020")), /Hmong and Filipino.*Southeast Asian/);
});

test("Armour Square keeps withheld Asian detail within the census totals", () => {
  const geoid = "N171400034";
  const area = groups.withJewish(get(geoid), geoid, rates);
  const archive = require("../data/place-plus/chicago.json").profiles[geoid].records.map(history.decode);
  const tract = get("14000US17031340400")["2020"];
  assert.deepEqual(tract.slice(0, 3), [1301, 90, 13]);
  assert.equal(tract[9], 1404);
  assert.ok(tract[10] & 16);
  for (const [selected, asian, nh, east, other, unassigned] of [
    ["2010", 9771, 9750, 9340, 218, 77],
    ["2020", 10055, 10033, 9596, 225, 32]
  ]) {
    const result = groups.breakdown(area, { records: archive, selected });
    assert.equal(archive.find(r => String(r.year) === selected).asian, asian);
    assert.equal(result.asianTotal, nh);
    assert.equal(result.rows[0].count, east);
    assert.equal(result.rows.at(-1).count, other);
    assert.equal(result.unassignedAsian, unassigned);
    assert.equal(sum(result.rows.map(r => r.count)), result.total);
    assert.equal(Boolean(result.flags & 16), selected === "2020");
    assert.equal(groups.render(result).includes("withheld"), selected === "2020");
  }
  assert.equal(groups.breakdown(area, { records: archive, selected: "current" }).rows[0].count, 8698);
});

test("Caucasus origins move from European / White into Middle Eastern exactly once", () => {
  const us = get("01000US");
  assert.equal(us[2020][5], 2544154 + 360166 + 10321 + 21863);
  assert.equal(us[2000][5], 1512115 + 337554 + 5264 + 6143 + 525 + 1339);
  assert.equal(get("16000US0644000")[2020][5], 100617 + 99028 + 418 + 531);
  assert.equal(get("05000US06037")[2020][5], 176274 + 209915 + 542 + 771);
  const geoid = "16000US0630000"; // Glendale, California
  const source = get(geoid);
  const local = groups.withJewish(source, geoid, rates);
  const records = require("../data/census-race-history/160/06.json")[geoid].records.map(history.decode);
  const byYear = selected => groups.breakdown(local, { records, selected });
  const published = 7032 + 70358 + 58; // MENA, Armenian and Georgian
  assert.ok(source[2020][5] >= published && source[2020][5] <= published + 21);
  assert.equal(source[2000][5], 60443);
  assert.ok(Math.abs(source[2010][5] - (60443 / 105597 + source[2020][5] / 122519) / 2 * 117929) <= 1);
  const acsMiddle = 4062 + 61254; // B04004 includes Armenian directly.
  const proxy = (source[2020][5] - 7032 - 70358) / 122519;
  assert.equal(source.acs[5], acsMiddle + Math.round(proxy * 119810));
  for (const selected of ["2000", "2010", "2020", "current"]) {
    const chart = byYear(selected);
    const { rows, key } = chart;
    assert.equal(rows[6].label, "Middle Eastern");
    assert.equal(rows[6].count, source[key][5]);
    assert.equal(rows[3].count + rows[4].count + rows[6].count, source[key][3] + source[key][5]);
    assert.equal(sum(rows.map(r => r.count)), chart.total);
    assert.equal(sum(rows.map(r => Math.round(10 * r.share))), 1000);
    assert.match(groups.render(chart), /Armenian/);
  }
  assert.match(groups.render(byYear("2020")), /Armenian, Azerbaijani and Georgian/);
  assert.match(groups.render(byYear("current")), /Georgian shares from 2020 Census data/);
});

test("selecting a census or ACS changes only the matching breakdown and reconciles percentages", () => {
  for (const p of ["2000", "2010", "2020", "current"]) {
    const output = view(p);
    assert.equal(output.rows.length, 10);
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
    assert.deepEqual(view(period, { 2020: data[2020], jewish: { 2020: data.jewish[2020] } }), result);
    assert.equal(result.rows[8].share, p.ethnicity[0].share);
    assert.ok(result.rows.every(r => r.count === null && r.share >= 0));
    assert.equal(sum(result.rows.map(r => Math.round(r.share * 10))), 1000);
    assert.ok(sum(result.rows.slice(0, 3).map(r => r.share)) <= p.rows.find(r => r.key === "asian").share + 0.2);
  }
});

test("Jewish splits only European / White across census, historical, ACS and projection views", () => {
  for (const period of ["1990", "2000", "2010", "2020", "current", "projection:2030", "projection:2100"]) {
    const split = view(period);
    const before = view(period, original);
    const [white, jewish] = split.rows.slice(3, 5);
    assert.equal(white.label, "European / White");
    assert.equal(jewish.label, "Jewish");
    assert.ok(jewish.share > 0 && white.share >= 0);
    assert.equal(Math.round(10 * (white.share + jewish.share)), Math.round(10 * before.rows[3].share));
    if (white.count !== null) assert.equal(white.count + jewish.count, before.rows[3].count);
    assert.deepEqual(split.rows.slice(0, 3), before.rows.slice(0, 3));
    assert.deepEqual(split.rows.slice(5), before.rows.slice(4));
    assert.match(groups.render(split), /Jewish \(est\.\)/);
    const historical = ["1990", "2000", "2010"].includes(period);
    assert.match(groups.render(split), historical ? /county averages/ : /2017 Bay Area study/);
  }
  assert.equal(data.jewish[2020].count, Math.round(original[2020][3] * rates[sunnyvale][2] / 1e9));
  assert.equal(original[2020].length, 11);
});

test("missing estimates keep the original categories, and zero estimates are valid", () => {
  for (const index of [null, {}, { [sunnyvale]: [0, 0, 2e9, 0] }]) {
    const fallback = view("2020", groups.withJewish(original, sunnyvale, index));
    assert.equal(fallback.rows.length, 9);
    assert.equal(fallback.rows[3].count, original[2020][3]);
    assert.match(groups.render(fallback), /Jewish estimate is unavailable/);
  }
  for (const rate of [0, 1e9]) {
    const { rows } = view("2020", groups.withJewish(original, sunnyvale, { [sunnyvale]: [0,0,rate] }));
    assert.equal(rows[4].count, rate ? original[2020][3] : 0);
    assert.equal(rows[3].count + rows[4].count, original[2020][3]);
  }
  assert.equal(groups.withJewish(original, sunnyvale, { "04000US06": [0,0,100] }).jewish[2020].scope, "state");
});

test("state estimates reconcile to national totals and use the correct local boundaries", () => {
  const national = groups.withJewish(get("01000US"), "01000US", rates);
  const states = Object.keys(rates).filter(g => g.startsWith("04000US"));
  assert.equal(states.length, 51);
  const estimates = states.map(g => groups.withJewish(get(g), g, rates).jewish);
  for (const period of ["2000", "2010", "2020", "acs"]) {
    assert.equal(sum(estimates.map(s => s[period].count)), national.jewish[period].count);
  }
  assert.equal(national.jewish[2020].count, 6411110);
  assert.deepEqual(rates["N0667000MISSION"].slice(0, 2), rates["06075"].slice(0, 2));
  assert.ok(Array.isArray(rates["16000US3651000"])); // New York spans multiple counties.
  assert.ok(rates["36047"][2] > rates["06085"][2]);
  const blockGroup = groups.withJewish(original, "15000US060850000001", rates).jewish;
  assert.equal(blockGroup[2020].scope, "county");
  assert.equal(blockGroup[2020].count, Math.round(original[2020][3] * rates["06085"][2] / 1e9));
  assert.deepEqual(groups.withJewish(original, "04000US72", rates).jewish, {});
});

test("New York neighborhood profiles use the matching UJA study and preserve other groups", () => {
  const boroughPark = "N3651000BK1202";
  const source = get(boroughPark);
  const local = groups.withJewish(source, boroughPark, rates);
  const records = require("../data/place-plus/nyc.json").profiles[boroughPark].records.map(history.decode);
  for (const [selected, year] of [["2000", 2002], ["2010", 2011], ["2020", 2023], ["current", 2023]]) {
    const state = { records, selected };
    const before = groups.breakdown(source, state);
    const result = groups.breakdown(local, state);
    assert.equal(result.jewishScope, "ny" + year);
    assert.match(groups.render(result), new RegExp(year + " UJA New York"));
    assert.doesNotMatch(groups.render(result), /same fraction applies|use county averages/);
    assert.equal(result.rows[3].count + result.rows[4].count, before.rows[3].count);
    assert.deepEqual(result.rows.slice(5), before.rows.slice(4));
    assert.equal(sum(result.rows.map(row => row.count)), result.total);
    assert.equal(sum(result.rows.map(row => Math.round(row.share * 10))), 1000);
  }
  const count = local.jewish[2020].count;
  assert.equal(sum(source[2020].slice(0, 9)), 93905);
  assert.ok(count > 0.6 * 93905 && count < source[2020][3]);
  assert.ok(rates[boroughPark][2] > rates["36047"][2]);
  assert.ok(rates[boroughPark][2] > rates["N3651000BK1001"][2]); // Bay Ridge
  assert.ok(rates["86000US11219"][2] > rates["86000US11209"][2]);
  assert.ok(rates["86000US11219"][2] < 1e9);
  // Bay Ridge has a clear decennial trend and qualifies for projections.
  const geoid = "N3651000BK1001";
  const trend = require("../data/place-plus/nyc.json").profiles[geoid].records.map(history.decode);
  const forecast = forecasts.build(trend, { geoid });
  const scenario = groups.breakdown(groups.withJewish(get(geoid), geoid, rates),
    { records: trend, selected: "projection:2030", projection: forecast });
  assert.equal(scenario.jewishScope, "ny2023");
  assert.equal(scenario.rows[4].count, null);
  assert.equal(scenario.key, "2020");
});

test("California neighborhood, place and ZIP profiles identify their local model", () => {
  for (const [city, geoid, scope, label] of [
    ["la", "N0644000PICOROBERTSON", "la", /2021 Los Angeles study/],
    ["la", "N0644000FAIRFAX", "la", /2021 Los Angeles study/],
    ["sf", "N0667000MISSION", "bay", /regional age patterns/],
    ["sf", "N0667000INNERRICHMOND", "bay", /regional age patterns/]
  ]) {
    const base = get(geoid);
    const local = groups.withJewish(base, geoid, rates);
    const records = require("../data/place-plus/" + city + ".json").profiles[geoid].records.map(history.decode);
    assert.equal(local.jewish[2010].scope, "county");
    for (const selected of ["2020", "current"]) {
      const before = groups.breakdown(base, { records, selected });
      const after = groups.breakdown(local, { records, selected });
      assert.equal(after.jewishScope, scope);
      assert.match(groups.render(after), label);
      assert.equal(after.rows[3].count + after.rows[4].count, before.rows[3].count);
      assert.deepEqual(after.rows.slice(5), before.rows.slice(4));
      assert.equal(sum(after.rows.map(r => Math.round(r.share * 10))), 1000);
    }
  }
  const pico = rates.N0644000PICOROBERTSON[2];
  const fairfax = rates.N0644000FAIRFAX[2];
  assert.ok(pico < 1e9 && pico > fairfax && fairfax > rates["06037"][2]);
  assert.ok(rates["86000US90035"][2] > rates["86000US90036"][2]);
  assert.notEqual(rates.N0667000MISSION[2], rates.N0667000INNERRICHMOND[2]);
  assert.equal(rates.surveys["86000US94118"][2], "bay");
  assert.equal(rates.surveys["86000US94703"][2], "eastbay");
  assert.equal(rates.surveys["16000US0606000"][2], "eastbay"); // Berkeley
  assert.equal(rates.surveys["16000US0644000"], undefined);
  assert.equal(rates.surveys["16000US0667000"], undefined);
});

test("all locally weighted neighborhoods balance to their city or borough totals", () => {
  const boroughs = { BX: "36005", BK: "36047", MN: "36061", QN: "36081", SI: "36085" };
  const cities = ["3651000", "1714000", "4260000", "5363000", "4835000", "0644000", "0667000"];
  const totals = new Map();
  for (const city of cities) {
    const neighborhoods = read("N/" + city + ".json.gz");
    for (const [g, record] of Object.entries(neighborhoods)) {
      const estimates = groups.withJewish(record, g, rates).jewish;
      const parent = city === "3651000" ? "05000US" + boroughs[g.slice(8, 10)] : "16000US" + city;
      if (!totals.has(parent)) totals.set(parent, {});
      const counts = totals.get(parent);
      for (const [key, row] of Object.entries(record)) {
        if (city !== "3651000" && (key === "2000" || (key === "2010" && city !== "5363000"))) continue;
        if (!row[3]) continue;
        const { count } = estimates[key];
        assert.ok(count >= 0 && count <= row[3], g);
        counts[key] = (counts[key] ?? 0) + count;
      }
    }
  }
  assert.equal(totals.size, 11);
  for (const [g, counts] of totals) {
    const parent = groups.withJewish(get(g), g, rates);
    for (const [key, count] of Object.entries(counts)) assert.equal(count, parent.jewish[key].count, g + " " + key);
  }
  for (const [g, periods] of Object.entries(rates.surveys)) {
    assert.ok(g.startsWith("N") || g.startsWith("86000US") || g.startsWith("16000US06"));
    periods.forEach((study, i) => {
      if (study) assert.ok(Number.isInteger(rates[g][i]) && rates[g][i] >= 0 && rates[g][i] <= 1e9);
    });
  }
  const chicago = "N17140002";
  const westRidge = groups.withJewish(get(chicago), chicago, rates);
  assert.equal(westRidge.jewish[2010].scope, "county");
  assert.equal(westRidge.jewish[2020].scope, "chicago");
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
    if (!manifest.files.includes(file) && file !== "jewish.json.gz") return new Response("", { status: 404 });
    return new Response(readFileSync(path.join(root, file)));
  });
  for (const area of require("../data/urban-areas.json").areas.filter(item => item.isMergedUrbanArea)) {
    const result = await groups.mergedACS(area.componentGeoids);
    assert.ok(Math.abs(sum(result.acs.slice(0, 9)) - area.metrics.population) <= 1, area.name);
    const parts = await Promise.all(area.componentGeoids.map(groups.load));
    assert.equal(result.jewish.acs.count, sum(parts.map(p => p.jewish.acs.count)));
  }
  assert.equal(await groups.mergedACS(["40000US63217", "40000USXYZ00"]), null);
});

test("unpublished tract estimates account for previously released MENA counts", () => {
  for (const county of ["06037", "06075", "26163"]) {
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
  t.mock.method(globalThis, "fetch", async url => new Response(JSON.stringify(
    url.includes("jewish.json.gz") ? { rates } : { [sunnyvale]: original })));
  const pending = groups.bind(panel, sunnyvale, state, {});
  state.selected = "2010";
  await pending;
  assert.doesNotMatch(target.innerHTML, /2020 Census estimate/);
  await groups.bind(panel, sunnyvale, state, {});
  assert.match(target.innerHTML, /2010 Census estimate/);
  assert.match(target.innerHTML, /Jewish \(est\.\)/);
});
