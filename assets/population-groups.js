(function (root) {
  const common = typeof module === "object" && module.exports;
  const shards = common ? require("./race-combinations.js") : root.RaceCombinations;
  const { roundedShares } = common ? require("./census-race-projections.js") : root.CensusRaceProjections;
  const labels = ["East Asian", "South Asian", "Southeast Asian", "European / White",
    "African / Black", "Middle Eastern", "Indigenous", "Latin American", "Other or multiple groups"];
  const colors = ["#e5484d", "#8a51cf", "#008b86", "#559ce6", "#7d9b18", "#c24d93",
    "#bb7410", "#f39320", "#8a98a5"];
  const sum = values => values.reduce((a, b) => a + b, 0);
  const ratio = (a, b) => b > 0 ? a / b : 0;
  const total = cells => sum(cells.slice(0, 9));
  const valid = cells => Array.isArray(cells) && cells.length === 11 &&
    cells.every(n => Number.isSafeInteger(n) && n >= 0) &&
    cells[9] >= sum(cells.slice(0, 3)) && cells[9] <= sum(cells.slice(0, 3)) + cells[8];

  function pathFor(geoid) {
    const area = /^N(\d{7})[A-Z0-9]+$/.exec(geoid);
    return area ? `N/${area[1]}.json.gz` : shards.pathFor(geoid);
  }
  const version = "20261224-3";
  const loadBase = shards.shardLoader("population-groups", version, pathFor);
  const loadRates = shards.shardLoader("population-groups", version, () => "jewish.json.gz");
  const newYorkStudy = "https://www.jewishdatabank.org/databank/search-results/study/716";
  const surveys = {
    ny2002: ["2002 UJA New York", newYorkStudy],
    ny2011: ["2011 UJA New York", newYorkStudy],
    ny2023: ["2023 UJA New York", "https://communitystudy.ujafedny.org/explore-data"],
    la: ["2021 Los Angeles", "https://studyofjewishla.org/wp-content/uploads/2022/06/By-the-Numbers_FINAL2.pdf#page=7",
      "The Jewish estimate uses the 2021 Los Angeles study’s household map and ZIP areas.",
      "We approximate the distribution of Jewish households across ZIP clusters and use it to divide the city or county estimate. A separate estimate for the ZIP covering Pico-Robertson helps distinguish it from nearby areas. Household sizes and neighborhood boundaries vary."],
    eastbay: ["2011 East Bay", "https://www.jewishdatabank.org/content/upload/bjdb/604/C-CA-East_Bay_2011-Main_Report.pdf#page=27",
      "The Jewish estimate uses ZIP ranges from the 2011 East Bay study.",
      "We use the midpoint of each mapped percentage range to distribute the county estimate. Census blocks weight ZIP overlaps. Areas outside the mapped ranges use regional age patterns. Local patterns may have changed since 2011."],
    bay: ["2017 Bay Area", "https://jewishfed.org/wp-content/uploads/Geographic-.pdf#page=4",
      "The Jewish estimate uses local age data and the 2017 Bay Area study’s regional age patterns.",
      "The study reports ages for broad regions. We use the 2020 Census age mix in this area to distribute the county estimate. This indirect model cannot measure local differences between areas with similar age profiles."],
    chicago: ["2020 Metropolitan Chicago", "https://www.juf.org/population-study/"],
    phl: ["2019 Greater Philadelphia", "https://jewishphilly.org/communityportrait/"],
    sea: ["2014 Greater Seattle", "https://jewishinseattle.org/wp-content/uploads/2023/08/Community_Study_FINAL.pdf#page=46"],
    hou: ["2016 Greater Houston", "https://www.jewishdatabank.org/content/upload/bjdb/820/Houston%202016_Main%20Report%20Volume%20I.pdf#page=63"]
  };

  // The original eleven cells stay intact for reconciliation with Census totals.
  // Each rate is the estimated fraction of White after the Middle Eastern estimate is deducted.
  function withJewish(data, geoid, rates) {
    if (!data || !rates) return data;
    const level = geoid.slice(0, 3);
    const code = ["050", "060", "140", "150"].includes(level) ? geoid.slice(7, 12) : geoid;
    const ref = rates[code];
    const local = typeof ref === "string" ? rates[ref] : ref;
    const state = geoid.startsWith("N") ? geoid.slice(1, 3) :
      ["050", "060", "140", "150", "160", "500", "610", "620", "795", "950", "960", "970"].includes(level)
        ? geoid.slice(7, 9) : null;
    const scope = ["010", "020", "030", "040"].includes(level) ? "state" : "county";
    const jewish = {};
    ["2000", "2010", "2020", "acs"].forEach((key, i) => {
      const rate = local?.[i] ?? (state ? rates["04000US" + state]?.[i] : null);
      if (valid(data[key]) && Number.isInteger(rate) && rate >= 0 && rate <= 1e9) {
        const source = rates.surveys?.[geoid]?.[i];
        jewish[key] = { count: Math.round(data[key][3] * (rate / 1e9)),
          scope: local?.[i] == null ? "state" : Object.hasOwn(surveys, source) ? source : scope };
      }
    });
    return { ...data, jewish };
  }

  async function load(geoid) {
    const [data, rates] = await Promise.all([loadBase(geoid), loadRates("rates").catch(() => null)]);
    return withJewish(data, geoid, rates);
  }

  async function mergedACS(components) {
    const parts = await Promise.all(components.map(load));
    const rows = parts.map(p => p?.acs);
    if (!rows.length || !rows.every(valid)) return null;
    const result = { acs: rows.reduce((a, b) => a.map((value, i) => i === 10 ? value | b[i] : value + b[i])) };
    const estimates = parts.map(p => p.jewish?.acs);
    if (estimates.every(Boolean)) {
      result.jewish = { acs: { count: sum(estimates.map(e => e.count)), scope: "county" } };
    }
    return result;
  }

  // Preserve the selected year's race ceilings and ethnicity totals. Use the
  // reference census's non-Hispanic proportions only within those constraints.
  function allocate(capacities, weights, target) {
    const out = capacities.map(() => 0);
    for (let step = 0; step <= capacities.length && target > 1e-9; step++) {
      const remaining = capacities.map((value, i) => value - out[i]);
      const active = weights.map((weight, i) => remaining[i] > 1e-9 ? weight : 0);
      const basis = sum(active) ? active : remaining;
      const denominator = sum(basis);
      const assigned = basis.map((v, i) => Math.min(remaining[i], target * ratio(v, denominator)));
      assigned.forEach((value, i) => { out[i] += value; });
      target -= sum(assigned);
    }
    return out;
  }

  function scenario(base, cells, projection, older) {
    const race = projection ? Object.fromEntries(projection.rows.map(r => [r.key, r.share])) : older;
    const origin = projection ? Object.fromEntries(projection.ethnicity.map(r => [r.key, r.share])) : older;
    const universe = projection ? 100 : older.total;
    const share = name => 100 * race[name] / universe;
    const ethnicShare = key => origin.meta?.ethnicityShares?.[key] ??
      (origin[key] == null ? null : 100 * origin[key] / (origin.meta?.ethnicityTotal ?? universe));
    const latino = ethnicShare("hispanic");
    if (latino == null || !universe || ![race.white, race.black, race.native].every(Number.isFinite)) return null;
    if (race.asian == null && race.asianPacific == null) return null;
    const asian = race.asian != null ? share("asian") :
      share("asianPacific") * ratio(base.asian, base.asian + base.pacific);
    const caps = [share("white"), share("black"), share("native"), asian];
    caps.push(Math.max(0, 100 - sum(caps)));
    const other = base.total - base.white - base.black - base.native - base.asian;
    const weights = [ratio(cells[3] + cells[5], base.white), ratio(cells[4], base.black),
      ratio(cells[6], base.native), ratio(cells[9], base.asian),
      ratio(cells[8] - cells[9] + sum(cells.slice(0, 3)), other)].map((n, i) => n * caps[i]);
    const white = ethnicShare("whiteNonHispanic");
    const pool = 100 - latino;
    const fixed = white == null ? null : Math.max(pool - sum(caps.slice(1)), Math.min(white, pool, caps[0]));
    const [nhWhite, black, native, nhAsian] = fixed == null ? allocate(caps, weights, pool) :
      [fixed, ...allocate(caps.slice(1), weights.slice(1), pool - fixed)];
    const mena = nhWhite * ratio(cells[5], cells[3] + cells[5]);
    const values = [...cells.slice(0, 3).map(n => nhAsian * ratio(n, cells[9])),
      nhWhite - mena, black, mena, native, latino];
    return [...values, Math.max(0, 100 - sum(values))];
  }

  function breakdown(data, history) {
    const period = history.selected;
    const projection = history.projection?.projections?.find(item => period === `projection:${item.year}`);
    const earlier = history.records.find(r => r.year < 2000 && period === String(r.year));
    if (earlier && earlier.year < 1970) return null;
    const key = projection ? "2020" : earlier ? "2000" : period === "current" ? "acs" : period;
    const base = history.records.find(r => String(r.year) === key);
    const cells = data?.[key];
    if (!valid(cells) || !total(cells)) return null;
    if (key !== "acs" && (!base || total(cells) !== base.total ||
        cells[7] !== base.hispanic || cells[3] + cells[5] !== base.whiteNonHispanic)) return null;
    const modeled = Boolean(projection || earlier);
    const shares = modeled ? scenario(base, cells, projection, earlier) :
      cells.slice(0, 9).map(n => n / total(cells) * 100);
    if (!shares || shares.some(n => !Number.isFinite(n) || n < -1e-7) || Math.abs(sum(shares) - 100) > 1e-6) return null;
    const rounded = roundedShares(shares.map(n => Math.max(0, n)));
    const rows = labels.map((label, i) => ({ label, share: rounded[i], color: colors[i],
      count: modeled ? null : cells[i] }));
    const jewish = data.jewish?.[key];
    if (jewish) {
      // Divide the existing bar's tenths so the other eight shares stay identical.
      const white = rows[3];
      const tenths = Math.round(white.share * 10);
      const split = Math.round(tenths * ratio(jewish.count, cells[3]));
      white.share = (tenths - split) / 10;
      if (!modeled) white.count -= jewish.count;
      rows.splice(4, 0, { label: "Jewish", share: split / 10, color: "#4647b8",
        count: modeled ? null : jewish.count });
    }
    return { rows, flags: cells[10], key, projection, earlier, jewishScope: jewish?.scope,
      asianTotal: modeled ? null : cells[9], unassignedAsian: modeled ? null : cells[9] - sum(cells.slice(0, 3)),
      total: modeled ? null : total(cells) };
  }

  function control() {
    return `<section class="race-ethnicity-detail population-groups" aria-label="Canadian-style population groups">
      <span class="stat-label">Canadian-style population groups</span>
      <div data-population-groups><p class="stat-note">Loading estimates…</p></div>
    </section>`;
  }

  function render(result) {
    const { key, flags, projection, earlier, rows, jewishScope } = result;
    const name = projection ? `${projection.year} scenario` : earlier ? `${earlier.year} approximation` :
      key === "acs" ? "ACS 2024 5-year estimate" : `${key} Census estimate`;
    const explanation = projection ? "The projected race and ethnicity totals use the 2020 subgroup mix. These are illustrative percentages, with no ACS input." :
      earlier ? "Approximate shares use this census’s broad categories with the 2000 local mix, including the Asian share of the combined Asian and Pacific Islander category." :
      (flags & 16) ? "The Census Bureau withheld some 2020 Asian subgroup counts. These estimates use related counts that include people reporting more than one group." :
      (flags & 4) ? "Some group shares use surrounding census tracts." :
      (flags & 11) ? "Missing local detail is estimated from earlier counts or larger areas." : "";
    const source = key === "acs" ? "The 2020–2024 ACS supplies race, Hispanic origin, detailed Asian groups and single ancestry. Small samples can produce estimates of zero." :
      key === "2020" ? "The 2020 Census supplies race and Hispanic origin. The Detailed DHC-A supplies detailed origins. Missing cells use available subgroups, prior census patterns or nearby areas." :
      key === "2010" ? "The 2010 Census supplies race, Hispanic origin and Asian groups. The Middle Eastern share within White is estimated midway between the 2000 and 2020 proxies." :
      "The 2000 Census supplies race, Hispanic origin, Asian groups and first-reported ancestry.";
    const caucasus = key === "2000" ? "The 2000 local tables list Armenian separately. Only the national table also identifies Azerbaijani, Georgian and North Caucasian origins." :
      key === "acs" ? "We use Armenian single ancestry and estimate Azerbaijani and Georgian shares from 2020 Census data where available." :
      "This includes Armenian, Azerbaijani and Georgian origins. The 2020 tables group North Caucasian origins with unrelated responses.";
    const table = key === "acs" ? "https://api.census.gov/data/2024/acs/acs5/groups/B02015.html" :
      key === "2020" ? "https://www.census.gov/data/tables/2023/dec/2020-census-detailed-dhc-a.html" :
      key === "2010" ? "https://api.census.gov/data/2010/dec/sf1/groups/PCT5.html" :
      "https://api.census.gov/data/2000/dec/sf1/groups/PCT005.html";
    const yearBook = { "2000": 2000, "2010": 2011, "2020": 2019, acs: 2023 }[key];
    const study = surveys[jewishScope];
    const note = study ? study[2] ?? `The Jewish estimate uses ZIP areas from the ${study[0]} study. Survey and map boundaries can differ.` :
      jewishScope ? "Jewish estimates cover only the share separated from European / White. " +
      (jewishScope === "county" ? "Local estimates use county averages." : "Estimates use state totals.") :
      "A separate Jewish estimate is unavailable for this area and year. European / White remains combined.";
    const method = study ? study[3] ?? "We use the study’s distribution across areas to divide the city or county estimate. Census blocks weight intersections between ZIP areas and neighborhoods. Residents outside the study’s named areas share the remaining estimate. " +
      (jewishScope === "sea" ? "Seattle uses the distribution of Jewish adults as a proxy for all ages. " : "") +
      "These are modeled shares, and variation within each survey area is uncertain." :
      jewishScope === "county" ? "PRRI’s 2020 religious affiliation estimates guide the distribution across counties. This profile uses a county average or a blend of county averages." : "";
    const asianDetail = result.asianTotal > 0 ?
      `Of ${result.asianTotal.toLocaleString("en-US")} non-Hispanic Asian-alone residents, ${(result.asianTotal - result.unassignedAsian).toLocaleString("en-US")} are assigned to the three Asian regions. ${result.unassignedAsian.toLocaleString("en-US")} are included in “Other or multiple groups” because their origin is outside those regions or unresolved.` : "";
    const bars = rows.map(row => `<div class="bar-row historical-race-row">
      <span>${row.label}${row.label === "Jewish" ? " (est.)" : ""}</span>
      <span class="bar-track" aria-hidden="true"><span class="bar-fill" style="width:${row.share}%;background:${row.color}"></span></span>
      <span class="bar-value">${row.share.toFixed(1)}%${row.count == null ? "" : `<small>${row.count.toLocaleString("en-US")}</small>`}</span>
    </div>`).join("");
    return `<p class="stat-note population-group-period"><strong>${name}</strong> · One group per person</p>
      ${explanation ? `<p class="stat-note">${explanation}</p>` : ""}
      ${bars}
      ${asianDetail ? `<p class="stat-note">${asianDetail}</p>` : ""}
      <p class="stat-note">${note}</p>
      <details class="race-projection-details">
        <summary>How these estimates are grouped</summary>
        <p class="stat-note">This custom grouping approximates Canadian population groups with U.S. data. ${source}</p>
        <p class="stat-note">Latin American uses Hispanic or Latino of any race. This includes some people of Spanish origin and misses some Latin Americans, including many Brazilians. All other groups use non-Hispanic counts.</p>
        <p class="stat-note">Asian subgroups are scaled to the non-Hispanic Asian population. Hispanic residents who reported Asian alone are included in Latin American. Vietnamese is included in East Asian. Hmong and Filipino are included in Southeast Asian.</p>
        <p class="stat-note">Middle Eastern combines Middle Eastern, North African and separately identifiable Caucasus origins. ${caucasus} We subtract this estimate from non-Hispanic White so each person counts once.</p>
        <p class="stat-note">Indigenous uses American Indian or Alaska Native alone.</p>
        ${jewishScope ? `<p class="stat-note">Jewish identity can overlap any group. This custom row estimates only the overlap with the remaining European / White group. It leaves every other group unchanged. The U.S. Census does not count Jewish identity.</p>
        <p class="stat-note">The estimate uses ${yearBook} American Jewish Year Book state figures and Pew’s finding that 92% of U.S. Jewish adults identified as non-Hispanic White in 2020. We apply this national percentage to all ages. ${method} ${projection ? "This scenario holds the 2020 split fixed." : earlier ? "This approximation uses the 2000 split." : ""}</p>` : ""}
        <p class="stat-note">Other or multiple groups includes Pacific Islanders, people reporting multiple races and responses outside these groups. Percentages use the entire population and are rounded to total 100%.</p>
        <div class="population-group-sources">
          <a class="race-history-source" href="${table}" target="_blank" rel="noreferrer">U.S. source table ↗</a>
          ${flags & 16 ? '<a class="race-history-source" href="https://www2.census.gov/programs-surveys/decennial/2020/data/detailed-dhc-a/detailed-dhc-a-summary-file-technical-document.pdf#page=8" target="_blank" rel="noreferrer">Census suppression rules ↗</a>' : ""}
          ${study ? `<a class="race-history-source" href="${study[1]}" target="_blank" rel="noreferrer">${study[0]} study ↗</a>` : ""}
          ${jewishScope ? '<a class="race-history-source" href="https://www.pewresearch.org/religion/2021/05/11/jewish-americans-in-2020/" target="_blank" rel="noreferrer">Pew survey ↗</a>' : ""}
          <a class="race-history-source" href="https://www23.statcan.gc.ca/imdb/p3Var.pl?Function=DECI&amp;Id=1323415" target="_blank" rel="noreferrer">Canadian definitions ↗</a>
          <a class="race-history-source" href="docs/population-groups.md" download>Download method (.md)</a>
        </div>
      </details>`;
  }

  function bind(section, geoid, history, profile) {
    const target = section.querySelector("[data-population-groups]");
    if (!target) return;
    const period = history.selected;
    const current = () => target.isConnected && history.selected === period;
    function message(text) {
      target.innerHTML = `<p class="stat-note">${text}</p>`;
    }
    if (Number(period) < 1970) {
      message("The archived categories for this year can’t support a comparable breakdown. Choose a more recent census.");
      return;
    }
    if (period === "current" && profile.detail?.release?.id !== "acs2024_5yr") {
      message("The detailed ACS breakdown is available for the 2024 five-year release.");
      return;
    }
    async function populate() {
      message("Loading estimates…");
      try {
        const data = profile.componentGeoids ? await mergedACS(profile.componentGeoids) : await load(geoid);
        if (!current()) return;
        const result = breakdown(data, history);
        if (result) target.innerHTML = render(result);
        else if (history.records.some(r => String(r.year) === period && r.total === 0) ||
          (period === "current" && valid(data?.acs) && !total(data.acs))) message("No residents were recorded for this area.");
        else message("There isn’t enough comparable detail for this area and year.");
      } catch {
        if (!current()) return;
        message('Could not load population groups. <button type="button">Retry</button>');
        target.querySelector("button").addEventListener("click", populate, { once: true });
      }
    }
    return populate();
  }

  const api = { pathFor, load, withJewish, mergedACS, breakdown, control, render, bind };
  if (common) module.exports = api;
  else root.PopulationGroups = api;
})(globalThis);
