const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { gunzipSync } = require("node:zlib");
const { test } = require("node:test");
const path = require("node:path");
const plus = require("../assets/place-plus.js");
const mixed = require("../assets/race-combinations.js");
const history = require("../assets/census-race-history.js");
const { cities } = require("../data/place-plus/index.json");
const places = require("../data/place-plus/places.json");
const cityData = city => require(`../data/place-plus/${city.key}.json`);

test("Place+ has exactly one selectable polygon and profile per directory entry", () => {
  const ids = new Set();
  for (const city of cities) {
    const { features, profiles } = cityData(city);
    assert.ok(places[city.code]);
    assert.equal(features.length, city.areas.length);
    assert.equal(Object.keys(profiles).length, features.length);
    const directory = new Map(city.areas.map(entry => [entry.id, entry]));
    const [west, south, east, north] = city.bounds;
    for (const feature of features) {
      const id = feature.properties.full_geoid;
      assert.ok(plus.isNeighborhood(id) && id.slice(1, 8) === city.code, id);
      assert.ok(!ids.has(id));
      ids.add(id);
      assert.equal(profiles[id].name, directory.get(id).name);
      assert.equal(profiles[id].population, directory.get(id).population);
      assert.equal(profiles[id].population, profiles[id].records.at(-1)[2]);
      assert.ok(profiles[id].land >= 0 && profiles[id].units >= 0);
      assert.ok(["Polygon", "MultiPolygon"].includes(feature.geometry.type));
      const polygons = feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
      assert.ok(polygons.length);
      for (const polygon of polygons) {
        assert.ok(polygon.length);
        for (const ring of polygon) {
          assert.ok(ring.length >= 4);
          assert.deepEqual(ring[0], ring.at(-1));
          for (const [x, y] of ring) {
            assert.ok(x >= west - 0.0001 && x <= east + 0.0001 && y >= south - 0.0001 && y <= north + 0.0001, id);
          }
        }
      }
    }
  }
  assert.ok(ids.size >= 945);
  assert.ok(!plus.isNeighborhood("16000US3651000"));
});

test("neighborhood counts across every city reconcile to published census totals and all 57 combinations", () => {
  for (const city of cities) {
    const geoid = plus.fullId(city.code);
    const official = require(`../data/census-race-history/${history.shardFor(geoid)}`)[geoid].records;
    const file = path.join(__dirname, "../data/race-combinations", mixed.pathFor(geoid));
    const details = JSON.parse(gunzipSync(readFileSync(file)))[geoid];
    const areas = Object.values(cityData(city).profiles);
    for (const year of [2000, 2010, 2020]) {
      const total = Array(10).fill(0);
      const counts = Array(57).fill(0);
      for (const area of areas) {
        const row = area.records.find(r => r[0] === year);
        const record = history.decode(row);
        assert.ok(mixed.breakdown(area.combinations, record), area.name);
        row.slice(2, 12).forEach((n, i) => total[i] += n);
        area.combinations[year].forEach((n, i) => counts[i] += n);
      }
      assert.deepEqual(total, official.find(r => r[0] === year).slice(2, 12), city.key + year);
      assert.deepEqual(counts, details[year], city.key + year);
    }
    for (const area of areas) {
      if (!area.acs) continue;
      const result = mixed.breakdown(area.combinations, null);
      assert.ok(result && Math.abs(result.total - area.acs.B03002001) < 0.001, area.name);
    }
  }
});

test("local search handles neighborhood aliases, boroughs, city names and ordinary places without duplicate cities", () => {
  const rows = plus.directory(cities, places, { "06": "CA" });
  const first = q => plus.search(rows, q)[0]?.full_geoid;
  for (const [q, id] of Object.entries({
    "Williamsburg": "N3651000BK0102", "BK0102": "N3651000BK0102", "The Loop": "N171400032",
    "Mission District": "N0667000MISSION", "Mission SF": "N0667000MISSION", Hollywood: "N0644000HOLLYWOOD",
    "NYC": "16000US3651000", "New York": "16000US3651000", LA: "16000US0644000",
    "San Francisco": "16000US0667000", "Sunnyvale CA": "16000US0677000", "0677000": "16000US0677000"
  })) assert.equal(first(q), id, q);
  assert.match(first("Brooklyn"), /^N3651000BK/);
  assert.match(first("Harlem"), /^N3651000MN/);
  assert.equal(rows.filter(r => r.full_geoid === "16000US3651000").length, 1);
  assert.deepEqual(plus.search(rows, "    "), []);
});

test("Place+ requests only visible cities, retries failed loads and never hides an unfinished parent", async () => {
  const city = cities.find(c => c.key === "sf");
  const reads = [];
  let visible = false, fail = true, errors = 0, added = 0;
  class Style {}
  const ol = {
    layer: { Vector: class { setZIndex() {} setVisible(v) { visible = v; } getVisible() { return visible; } } },
    source: { Vector: class { addFeatures(features) { added += features.length; } } },
    style: { Style, Fill: Style, Stroke: Style, Text: Style },
    proj: { transformExtent: e => e }, extent: { intersects: (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1] }
  };
  const map = { addLayer() {}, getSize() {}, getView: () => ({
    getZoom: () => 11, getProjection() {}, calculateExtent: () => city.bounds
  }) };
  const format = { readFeatures: data => data.features.map(f => ({
    get: k => f.properties[k], getGeometry: () => f.geometry, setId() {}, setProperties() {}
  })) };
  const layer = plus.create({ ol, map, format, states: {}, changed() {}, reportError: () => errors++,
    async readJson(url) {
      const name = url.split("?")[0].split("/").at(-1);
      reads.push(name);
      if (name === "index.json") return structuredClone({ version: 1, cities });
      if (fail) throw Error("unavailable");
      return cityData(city);
    }
  });
  await layer.refresh();
  assert.deepEqual(reads, []);
  await layer.index();
  visible = true;
  await layer.refresh();
  assert.equal(errors, 1);
  assert.equal(layer.replaces(plus.fullId(city.code)), false);
  fail = false;
  await Promise.all([layer.refresh(), layer.area("N0667000MISSION")]);
  assert.equal(layer.replaces(plus.fullId(city.code)), true);
  assert.equal(layer.replaces("16000US0644000"), false);
  assert.deepEqual(reads, ["index.json", "sf.json", "sf.json"]);
  assert.equal(added, city.areas.length);
  await assert.rejects(layer.area("N0667000INVALID"));
});
