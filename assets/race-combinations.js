(function (root) {
  const names = ["White", "Black", "American Indian / Alaska Native", "Asian",
    "Native Hawaiian / Pacific Islander", "Some other race"];
  // The Census lists the combinations in race order, grouped by number of races.
  const labels = [];
  function combinations(start, remaining, parts) {
    if (!remaining) {
      labels.push(parts.length === 2 ? parts.join(" and ") : parts.join(", "));
      return;
    }
    for (let i = start; i <= names.length - remaining; i++) {
      combinations(i + 1, remaining - 1, [...parts, names[i]]);
    }
  }
  for (let count = 2; count <= 6; count++) combinations(0, count, []);
  const acsLabels = [labels[0], labels[1], labels[2], labels[4], labels[5], labels[8],
    "All other two-race combinations", "Three races", "Four or more races"];

  function pathFor(geoid) {
    const match = /^(\d{3})00US([0-9A-Z-]*)$/.exec(geoid);
    if (!match) return null;
    const prefix = match[2].slice(0, ["140", "150"].includes(match[1]) ? 3 : 2);
    return `${match[1]}/${prefix || "us"}.json.gz`;
  }

  // Both profile panels use the same public, gzipped geographic shards.
  function shardLoader(folder, version, pathForGeoid = pathFor) {
    const cache = new Map();
    async function read(path) {
      const response = await fetch(`data/${folder}/${path}?v=${version}`);
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Profile detail could not load.");
      const bytes = new Uint8Array(await response.arrayBuffer());
      // Hosts may already have decompressed a .gz file via Content-Encoding.
      if (bytes[0] !== 31 || bytes[1] !== 139) return JSON.parse(new TextDecoder().decode(bytes));
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      return new Response(stream).json();
    }

    return async function load(geoid) {
      const path = pathForGeoid(geoid);
      if (!path) return null;
      if (!cache.has(path)) {
        if (cache.size >= 8) cache.delete(cache.keys().next().value);
        cache.set(path, read(path).catch((error) => { cache.delete(path); throw error; }));
      }
      return (await cache.get(path))?.[geoid] || null;
    };
  }
  const load = shardLoader("race-combinations", "20261221");

  async function mergedACS(components) {
    // Custom urban areas use the same disjoint component urban areas as their ACS profiles.
    // Never show the first component's data alone, even when the IDs coincide.
    const parts = await Promise.all(components.map(load));
    if (!parts.length || parts.some(p => p?.acs?.length !== 11)) return null;
    return { acs: parts[0].acs.map((_, i) => parts.reduce((sum, p) => sum + p.acs[i], 0)) };
  }

  function breakdown(data, record, projectedShare = null) {
    const acs = !record;
    const cells = data?.[acs ? "acs" : record.year];
    if (!Array.isArray(cells)) return null;
    const keys = acs ? acsLabels : labels;
    const counts = acs ? cells.slice(2) : cells;
    const total = acs ? cells[0] : record.total;
    const multiple = acs ? cells[1] : record.multiple;
    if (!Number.isFinite(total) || !Number.isFinite(multiple) || multiple < 0 || multiple > total + 0.0001 ||
        counts.length !== keys.length || counts.some(c => !Number.isFinite(c) || c < 0 || (!acs && !Number.isSafeInteger(c))) ||
        Math.abs(counts.reduce((sum, count) => sum + count, 0) - multiple) > 0.0001) return null;
    if (!total || !multiple) return { total, multiple, rows: [] };
    const rows = counts.map((count, i) => ({
      label: keys[i], count, within: 100 * count / multiple,
      share: projectedShare == null ? 100 * count / total : projectedShare * count / multiple
    })).sort((a, b) => b.count - a.count);
    return { total, multiple, rows };
  }

  function render(target, data, record, projectedShare, profile) {
    const result = breakdown(data, record, projectedShare);
    const future = projectedShare != null;
    if (!result) {
      target.textContent = "Detailed combinations are unavailable for this area and year.";
      return;
    }
    if (!result.rows.length) {
      target.textContent = "No multiracial residents were counted in this table.";
      return;
    }
    const note = future
      ? "Illustrative split of the projected share. Each combination keeps its 2020 proportion within the multiracial population."
      : record
        ? "Each person appears once. The percentages show each combination’s share of all residents and of multiracial residents."
        : `ACS table C02003 includes Hispanic residents. It covers ${number(result.multiple)} multiracial residents of any ethnicity. The chart above shows only non-Hispanic residents in this category.`;
    const percent = (value) => value > 0 && value < 0.05 ? "&lt;0.1%" : pct(value);
    const table = (rows) => `<table class="race-projection-table combination-table">
      <thead><tr><th scope="col">Combination</th>${future ? "" : '<th scope="col">People</th>'}<th scope="col">Of all</th><th scope="col">Of mixed</th></tr></thead>
      <tbody>${rows.map(row => `<tr><th scope="row">${escapeHtml(row.label)}</th>
        ${future ? "" : `<td>${row.count > 0 && row.count < 0.5 ? "&lt;1" : number(row.count)}</td>`}
        <td>${percent(row.share)}</td><td>${percent(row.within)}</td></tr>`).join("")}</tbody></table>`;
    const first = Math.min(6, result.rows.filter(r => r.count > 0).length);
    const more = result.rows.slice(first);
    target.innerHTML = `<p class="stat-note">${escapeHtml(note)}</p>
      ${profile.neighborhood && !record ? '<p class="stat-note">Neighborhood counts are approximate and rounded separately.</p>' : ""}
      ${profile.componentGeoids ? '<p class="stat-note">Combined from the ACS tables for all component urban areas.</p>' : ""}
      ${table(result.rows.slice(0, first))}
      ${more.length ? `<details class="combination-more"><summary>Remaining ${more.length} combinations</summary>${table(more)}</details>` : ""}
      <p class="stat-note">${record ? record.year + " Census " + (record.year === 2000 ? "P3" : "P8") : "ACS 2024 5-year C02003"} · Includes all ethnicities</p>`;
  }

  function bind(section, geoid, history, profile) {
    const details = section.querySelector("[data-combinations]");
    if (!details) return;
    const target = details.querySelector("[data-combination-body]");
    const period = history.selected;
    const projection = history.projection?.projections?.find(p => period === `projection:${p.year}`);
    const record = history.records.find(r => String(r.year) === (projection ? "2020" : period));
    const projectedShare = projection?.rows.find(r => r.key === "multiple")?.share;
    async function populate() {
      target.textContent = "Loading race combinations…";
      try {
        const data = profile.componentGeoids ? await mergedACS(profile.componentGeoids) :
          profile.neighborhood?.combinations || await load(geoid);
        if (!target.isConnected || history.selected !== period) return;
        render(target, data, record, projectedShare, profile);
      } catch {
        if (!target.isConnected) return;
        target.innerHTML = 'Could not load the breakdown. <button type="button">Retry</button>';
        target.querySelector("button").addEventListener("click", populate, { once: true });
      }
    }
    details.addEventListener("toggle", () => {
      if (!details.isConnected) return;
      history.showCombinations = details.open;
      if (details.open && !target.childNodes.length) populate();
    });
    if (history.showCombinations) {
      details.open = true;
      populate();
    }
  }

  function control(record, projection, profile, merged) {
    if (merged && (record || projection || !profile.componentGeoids?.length)) return "";
    if (record && (!record.multiple || record.year < 2000)) return "";
    if (!record && !projection && profile.detail?.release?.id !== "acs2024_5yr") return "";
    const title = projection ? "Two or more races · 2020 mix applied" :
      record ? "Two or more races · View combinations" : "Mixed-race combinations · All ethnicities";
    return `<details class="combination-panel" data-combinations>
      <summary>${title}</summary><div class="combination-body" data-combination-body aria-live="polite"></div>
    </details>`;
  }

  const api = { labels, acsLabels, pathFor, shardLoader, breakdown, load, mergedACS, bind, control };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RaceCombinations = api;
})(globalThis);
