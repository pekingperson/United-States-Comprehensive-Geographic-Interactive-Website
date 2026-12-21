(function (root) {
  const VERSION = "20261221-1";
  const aliases = { nyc: ["NYC", "New York City"], sf: ["SF", "San Fran"], la: ["LA"], dc: ["DC", "Washington DC"] };
  const localNames = {
    chicago: { Loop: "The Loop", "Lake View": "Lakeview" },
    sf: { Mission: "Mission District", "South of Market": "SoMa" },
    la: { Downtown: "DTLA", Venice: "Venice Beach" }
  };
  const isNeighborhood = id => /^N\d{7}[A-Z0-9]+$/.test(id);
  const fullId = code => "16000US" + code;
  const normalize = value => value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const matches = (name, term, parts) => name === term ? 0 : name.startsWith(term + " ") ? 1 :
    name.startsWith(term) ? 2 : name.includes(" " + term) ? 3 : parts.every(p => name.includes(p)) ? 5 : Infinity;

  function directory(cities, places, states) {
    const rows = [];
    const parents = new Set();
    for (const city of cities) {
      const cityId = fullId(city.code);
      parents.add(cityId);
      const cityName = city.name + ", " + city.state;
      const alternate = (aliases[city.key] || []).map(normalize);
      const alias = alternate.join(" ");
      rows.push({ full_geoid: cityId, full_name: cityName, name: normalize(city.name),
        meta: city.areas.length + " areas · Explore " + city.name, alternate,
        search: normalize([cityName, alias, places[city.code], cityId].join(" ")) });
      for (const area of city.areas) {
        const location = [area.borough, city.name, city.state].filter(Boolean).join(", ");
        const name = normalize(area.name);
        const local = localNames[city.key]?.[area.name];
        rows.push({ full_geoid: area.id, full_name: area.name, name, meta: location,
          alternate: [local, area.nta, ...(area.aliases || "").split(",")].filter(Boolean).map(normalize),
          borough: normalize(area.borough || ""),
          search: normalize([area.name, location, area.aliases, area.nta, alias, local, area.id].join(" ")) });
      }
    }
    for (const [code, label] of Object.entries(places)) {
      const geoid = fullId(code);
      if (parents.has(geoid)) continue;
      const state = states[code.slice(0, 2)] || "";
      const name = label.split(",")[0].replace(/ (city|town|village|CDP|borough|municipality)$/i, "");
      rows.push({ full_geoid: geoid, full_name: label, name: normalize(name), meta: "Place · " + state,
        search: normalize([name, state, label, geoid].join(" ")) });
    }
    return rows;
  }

  function search(rows, query) {
    const term = normalize(query);
    if (!term) return [];
    const parts = term.split(" ");
    const results = [];
    for (const row of rows) {
      const exact = row.name === term || row.alternate?.includes(term);
      let rank = exact ? (row.alternate ? -3 : 0) : matches(row.search, term, parts);
      if (isNeighborhood(row.full_geoid)) {
        if (exact) rank = -2;
        else if (row.borough === term || row.name.startsWith(term + " ")) rank = -1;
      }
      if (Number.isFinite(rank)) results.push({ row, rank });
    }
    return results.sort((a, b) => a.rank - b.rank || a.row.name.length - b.row.name.length ||
      a.row.full_name.localeCompare(b.row.full_name)).slice(0, 100).map(item => item.row);
  }

  function create({ ol, map, format, states, readJson, changed, reportError }) {
    const source = new ol.source.Vector();
    const line = new ol.style.Style({
      fill: new ol.style.Fill({ color: "rgba(18,112,120,0.025)" }),
      stroke: new ol.style.Stroke({ color: "#09676f", width: 1.35 })
    });
    const halo = new ol.style.Style({ stroke: new ol.style.Stroke({ color: "rgba(255,255,255,0.92)", width: 3 }) });
    const labels = new Map();
    const layer = new ol.layer.Vector({
      source, visible: false, minZoom: 6, declutter: true, renderBuffer: 60,
      style(feature, resolution) {
        const name = feature.get("name");
        if (resolution > 65) return [halo, line];
        if (!labels.has(name)) labels.set(name, new ol.style.Style({ text: new ol.style.Text({
          text: name, font: "600 12px system-ui, sans-serif", overflow: false,
          fill: new ol.style.Fill({ color: "#153f44" }),
          stroke: new ol.style.Stroke({ color: "rgba(255,255,255,0.95)", width: 3.5 })
        }) }));
        return [halo, line, labels.get(name)];
      }
    });
    layer.setZIndex(2.1);
    map.addLayer(layer);
    const requests = new Map();
    const cities = new Map();
    const entries = new Map();
    const loaded = new Set();
    let indexRequest, searchRequest;

    function read(file) {
      return readJson(`data/place-plus/${file}.json?v=${VERSION}`);
    }

    function index() {
      return indexRequest ??= read("index").then(data => {
        if (data.version !== 1 || !data.cities?.length) throw new Error("Invalid Place+ directory");
        for (const city of data.cities) {
          city.extent = ol.proj.transformExtent(city.bounds, "EPSG:4326", map.getView().getProjection());
          cities.set(fullId(city.code), city);
        }
        return data.cities;
      }).catch(error => { indexRequest = null; throw error; });
    }

    async function loadCity(city) {
      if (!requests.has(city.key)) {
        requests.set(city.key, read(city.key).then(data => {
          const features = format.readFeatures(data, { featureProjection: map.getView().getProjection() });
          const ids = new Set(city.areas.map(area => area.id));
          const rows = [];
          for (const [i, feature] of features.entries()) {
            const id = feature.get("full_geoid");
            const profile = data.profiles?.[id];
            if (!ids.delete(id) || !profile || !feature.getGeometry()) throw new Error("Invalid neighborhood");
            feature.setId(id);
            feature.setProperties({ name: profile.name, display_name: profile.name + ", " + city.name,
              population: profile.blocks ? profile.population : null });
            rows.push([id, { city, profile, feature: data.features[i] }]);
          }
          if (ids.size) throw new Error("Incomplete neighborhood layer");
          for (const [id, entry] of rows) entries.set(id, entry);
          source.addFeatures(features);
          loaded.add(fullId(city.code));
          changed();
          return city;
        }).catch(error => { requests.delete(city.key); throw error; }));
      }
      return requests.get(city.key);
    }

    async function area(id) {
      await index();
      const city = cities.get(fullId(id.slice(1, 8)));
      if (!city || !city.areas.some(a => a.id === id)) throw new Error("Unknown neighborhood");
      await loadCity(city);
      return entries.get(id);
    }

    async function refresh() {
      if (!layer.getVisible() || map.getView().getZoom() <= 6) return;
      const extent = map.getView().calculateExtent(map.getSize());
      try {
        const list = await index();
        await Promise.all(list.filter(city => ol.extent.intersects(city.extent, extent)).map(loadCity));
      } catch (error) {
        if (layer.getVisible()) reportError(error);
      }
    }

    async function results(query) {
      const list = await index();
      const rows = await (searchRequest ??= read("places").then(places => directory(list, places, states))
        .catch(error => { searchRequest = null; throw error; }));
      return search(rows, query);
    }

    function fit(city) {
      map.getView().fit(city.extent, { padding: [45, 45, 45, 45], maxZoom: 12, duration: 350 });
    }

    return { index, layer, cities, entries, refresh, results, area, fit, loadCity,
      setVisible(visible) { layer.setVisible(visible); if (visible) refresh(); },
      replaces(geoid) { return loaded.has(geoid); }
    };
  }

  const api = { create, directory, search, isNeighborhood, fullId };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PlacePlus = api;
})(globalThis);
