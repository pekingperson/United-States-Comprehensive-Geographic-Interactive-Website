(function (root) {
  const VERSION = "20261022-count-trends-v2";
  const YEARS = [2030, 2040, 2050, 2060, 2070, 2080, 2090, 2100];
  const KEYS = ["white", "black", "native", "asian", "pacific", "other", "multiple"];
  const LABELS = ["White", "Black", "American Indian / Alaska Native", "Asian",
    "Native Hawaiian / Pacific Islander", "Other race", "Two or more races"];
  const COLORS = ["#73b2ff", "#9fd400", "#d4a017", "#ff0000", "#00a6a6", "#996633", "#8c51b5"];
  const UNSAFE_LEVELS = new Set(["140", "150", "500", "610", "620", "795"]);
  const files = new Map();
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const sum = (values) => values.reduce((total, value) => total + value, 0);
  const validCount = (value) => Number.isFinite(value) && value >= 0;
  const percent = (count, total) => count / total * 100;

  function shardFor(geoid) {
    const match = /^(\d{3})00US([0-9A-Z-]*)$/.exec(geoid);
    return match ? `${match[1]}/${match[2].slice(0, ["140", "150"].includes(match[1]) ? 5 : 2) || "us"}.json` : null;
  }

  function readFile(path) {
    if (!files.has(path)) {
      if (files.size >= 16) files.delete([...files.keys()].find((key) => key !== "manifest.json"));
      files.set(path, root.CensusProfileSource.readJson(`data/census-projections/${path}?v=${VERSION}`)
        .catch((error) => { files.delete(path); throw error; }));
    }
    return files.get(path);
  }

  function decode(row, manifest) {
    if (!Array.isArray(row) || row.length !== 27 || row.some((value) => value !== null && !validCount(value))) {
      throw new Error("Invalid projection inputs.");
    }
    const current = { total: row[0], race: row.slice(1, 8), moe: row.slice(8, 15),
      hispanic: row[15], hispanicMoe: row[16], whiteNonHispanic: row[17], whiteNonHispanicMoe: row[18],
      migration: { abroad: row[19], abroadMoe: row[20], domestic: row[21], domesticMoe: row[22],
        asiaBorn: row[23], asiaBornMoe: row[24], asiaRecent: row[25], asiaRecentMoe: row[26] },
      year: manifest.midpoint, release: manifest.release };
    if (!validCurrent(current)) throw new Error("Inconsistent projection population totals.");
    return current;
  }

  async function load(geoid) {
    const path = shardFor(geoid);
    if (!path || UNSAFE_LEVELS.has(geoid.slice(0, 3))) return null;
    const manifest = await readFile("manifest.json");
    if (manifest?.version !== 1 || manifest.release !== "acs2024_5yr" || manifest.midpoint !== 2022 ||
        !Array.isArray(manifest.files) || !validNational(manifest.national)) {
      files.delete("manifest.json");
      throw new Error("Projection input index is unavailable.");
    }
    if (!manifest.files.includes(path)) return null;
    try {
      const shard = await readFile(path);
      if (shard?.version !== 1 || shard.release !== manifest.release || !shard.rows) throw new Error("Invalid projection shard.");
      return shard.rows[geoid] ? { current: decode(shard.rows[geoid], manifest), national: manifest.national } : null;
    } catch (error) {
      files.delete(path);
      throw error;
    }
  }

  function validNational(national) {
    return national && ["mid", "low", "hi"].every((scenario) => {
      const series = national[scenario];
      return series && Array.from({ length: 38 }, (_, index) => index + 2023)
        .every((year) => validCount(series[year]) && series[year] > 0);
    });
  }

  function validCurrent(current) {
    return current && current.year === 2022 && current.release === "acs2024_5yr" &&
      validCount(current.total) && current.total > 0 && Array.isArray(current.race) && current.race.length === 7 &&
      current.race.every(validCount) && Math.abs(sum(current.race) - current.total) <= 1 &&
      Array.isArray(current.moe) && current.moe.length === 7 && current.moe.every((value) => value === null || validCount(value)) &&
      [current.hispanic, current.whiteNonHispanic].every((value) => validCount(value) && value <= current.total) &&
      current.whiteNonHispanic <= current.race[0] && current.hispanic + current.whiteNonHispanic <= current.total;
  }

  function modernRecords(records) {
    return records.filter((record) => [2000, 2010, 2020].includes(record.year) && record.total > 0 &&
      KEYS.every((key) => validCount(record[key])) && Math.abs(sum(KEYS.map((key) => record[key])) - record.total) <= 1 &&
      validCount(record.hispanic) && validCount(record.whiteNonHispanic))
      .sort((a, b) => a.year - b.year);
  }

  function annualChange(records, key) {
    const last = records.at(-1), previous = records.at(-2);
    const recent = (last[key] - previous[key]) / (last.year - previous.year);
    if (records.length < 3) return recent;
    const older = (previous[key] - records[0][key]) / (previous.year - records[0].year);
    return 0.7 * recent + 0.3 * older;
  }

  function annualGrowthRate(records, key) {
    const last = records.at(-1), previous = records.at(-2);
    const recent = Math.log(last[key] / previous[key]) / (last.year - previous.year);
    if (records.length < 3 || records[0][key] <= 0) return recent;
    const older = Math.log(previous[key] / records[0][key]) / (previous.year - records[0].year);
    return 0.7 * recent + 0.3 * older;
  }

  function countGrowthRate(records, key, count, moe, current) {
    const previous = records.at(-2), last = records.at(-1);
    if (Math.min(previous[key], last[key], count) < 100 || moe == null || moe > count * 0.5) return 0;
    const historical = annualGrowthRate(records, key);
    // Compare ACS with 2010 across a full interval, not with the 2020 point count
    // as if two different instruments measured a two-year population change.
    if ((count - previous[key]) * Math.sign(historical) < -moe) return 0;
    const recent = Math.log(count / previous[key]) / (current.year - previous.year);
    // These are sensitivity assumptions, not fitted probability weights. Log
    // rates match the exponential projection and do not divide gains by an
    // already-expanded current population (which understated sustained growth).
    return clamp(0.5 * historical + 0.5 * recent, -0.06, 0.06);
  }

  function combinedMoe(values) {
    return values.every(validCount) ? Math.hypot(...values) : null;
  }

  function supportedTrend(records, key, currentCount, moe, current) {
    const last = records.at(-1), previous = records.at(-2);
    const change = percent(last[key], last.total) - percent(previous[key], previous.total);
    const countChange = last[key] - previous[key];
    if (Math.abs(change) < 1 || Math.abs(countChange) < 100 || last[key] < 100 || moe == null || moe > currentCount * 0.5) return false;
    if (Math.sign(change) !== Math.sign(countChange)) return false;
    if (records.length >= 3) {
      const earlier = percent(previous[key], previous.total) - percent(records[0][key], records[0].total);
      if (Math.sign(earlier) !== Math.sign(change) || Math.abs(earlier) < 0.3) return false;
    }
    const now = percent(currentCount, current.total), lastShare = percent(last[key], last.total);
    // ACS is a period estimate. Use its MOE as a tolerance, not a noisy two-year growth rate.
    const tolerance = Math.max(0.5, percent(moe, current.total));
    return (now - lastShare) * Math.sign(change) >= -tolerance &&
      (now - percent(previous[key], previous.total)) * Math.sign(change) >= Math.abs(change) * 0.5;
  }

  function migrationWeight(current, asianChange) {
    const m = current.migration;
    if (!m || ![m.abroad, m.abroadMoe, m.asiaRecent, m.asiaRecentMoe].every(validCount) ||
        m.abroad < 20 || m.abroad <= m.abroadMoe || m.asiaRecent <= m.asiaRecentMoe || asianChange <= 0) return 0;
    // Gross arrivals are NOT net migration: they only control sensitivity to changes
    // in the national immigration scenario; none are added to historical growth.
    const reliability = clamp(1 - m.abroadMoe / m.abroad, 0, 1);
    const destination = clamp(m.asiaRecent / Math.max(1, current.race[3]), 0, 1);
    return 0.35 * reliability * destination * clamp(m.abroad / asianChange, 0, 1);
  }

  function shares(counts, rates, years, decay, momentum, migration = 1) {
    const elapsed = decay * (1 - Math.exp(-years / decay));
    const future = counts.map((count, index) => count * Math.exp(rates[index] * elapsed * momentum * (index === 3 ? migration : 1)));
    const total = sum(future);
    return future.map((value) => percent(value, total));
  }

  function roundedShares(values) {
    const tenths = values.map((value) => Math.floor(value * 10));
    const remainder = Math.round(1000 - sum(tenths));
    const order = values.map((value, index) => ({ index, fraction: value * 10 - tenths[index] }))
      .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
    for (let i = 0; i < remainder; i += 1) tenths[order[i % order.length].index] += 1;
    return tenths.map((value) => value / 10);
  }

  function immigrationFactor(national, scenario, year, weight) {
    if (!weight || !validNational(national)) return 1;
    // Race-specific Census assumptions end in 2060. Hold that index after 2060;
    // the local damping still applies. Never invent official 2070-2100 race data.
    const through = Math.min(year, 2060);
    const values = Array.from({ length: through - 2023 + 1 }, (_, index) => national[scenario][2023 + index]);
    const ratio = sum(values) / values.length / national.mid[2023];
    return 1 + weight * (clamp(ratio, 0.5, 1.5) - 1);
  }

  function build(records, input, options = {}) {
    const unavailable = (reason) => ({ available: false, reason, projections: [] });
    if (options.merged) return unavailable("Custom merged boundaries need a combined historical series before they can be projected.");
    if (UNSAFE_LEVELS.has((options.geoid || "").slice(0, 3))) {
      return unavailable("These boundaries can be redrawn between censuses. A verified boundary crosswalk is needed before projecting them.");
    }
    const censuses = modernRecords(records);
    if (censuses.length < 2 || censuses.at(-1).year !== 2020 || censuses.at(-2).year !== 2010) {
      return unavailable("At least the 2010 and 2020 censuses with comparable modern categories are needed.");
    }
    const current = input?.current;
    if (!validCurrent(current)) return unavailable("Matching latest ACS estimates and sampling-error data are not available for this geography.");
    if (options.release && options.release !== current.release) return unavailable("The profile and projection inputs use different ACS releases; refresh the projection data first.");
    if (Math.min(current.total, ...censuses.map((record) => record.total)) < 1000) {
      return unavailable("The population is too small for this trend model (fewer than 1,000 residents in an input year).");
    }
    for (let i = 1; i < censuses.length; i += 1) {
      const ratio = censuses[i].total / censuses[i - 1].total;
      if (ratio < 0.65 || ratio > 1.6) return unavailable("A large population discontinuity needs review for annexation or boundary changes before extrapolating.");
    }
    if (current.total / censuses.at(-1).total < 0.75 || current.total / censuses.at(-1).total > 1.3) {
      return unavailable("The latest ACS population differs too much from the last census to extrapolate safely.");
    }
    const support = KEYS.map((key, index) => supportedTrend(censuses, key, current.race[index], current.moe[index], current));
    const ethnicitySupport = [supportedTrend(censuses, "hispanic", current.hispanic, current.hispanicMoe, current),
      supportedTrend(censuses, "whiteNonHispanic", current.whiteNonHispanic, current.whiteNonHispanicMoe, current)];
    // 2020 question/coding changes especially affect White / Other / Multiracial
    // comparisons. Fit their combined count; keep the latest ACS internal mix.
    // The three identities remain separately labeled, never relabeled as White.
    const fittedCensuses = censuses.map((record) => ({ ...record,
      classificationPool: record.white + record.other + record.multiple,
      remainingEthnicity: record.total - record.hispanic - record.whiteNonHispanic }));
    const poolCount = current.race[0] + current.race[5] + current.race[6];
    const poolMoe = combinedMoe([current.moe[0], current.moe[5], current.moe[6]]);
    const poolSupport = supportedTrend(fittedCensuses, "classificationPool", poolCount, poolMoe, current);
    // Reclassification within this pool cannot qualify an area by itself.
    if (![poolSupport, support[1], support[3], ...ethnicitySupport].some(Boolean)) {
      return unavailable("No sufficiently clear, ACS-supported local trend was found; projections are withheld instead of forcing a trend.");
    }
    const rates = KEYS.map((key, index) => countGrowthRate(censuses, key, current.race[index], current.moe[index], current));
    const poolRate = countGrowthRate(fittedCensuses, "classificationPool", poolCount, poolMoe, current);
    for (const index of [0, 5, 6]) rates[index] = poolRate;
    const ethnicCounts = [current.hispanic, current.whiteNonHispanic, current.total - current.hispanic - current.whiteNonHispanic];
    const ethnicKeys = ["hispanic", "whiteNonHispanic"];
    const ethnicMoes = [current.hispanicMoe, current.whiteNonHispanicMoe,
      combinedMoe([current.hispanicMoe, current.whiteNonHispanicMoe])];
    const ethnicRates = [...ethnicKeys, "remainingEthnicity"].map((key, index) =>
      countGrowthRate(fittedCensuses, key, ethnicCounts[index], ethnicMoes[index], current));
    const weight = migrationWeight(current, annualChange(censuses, "asian"));
    const historicalSupport = censuses.length >= 3 ? "Moderate historical support" : "Limited historical support (two censuses)";
    const baseline = current.race.map((count) => percent(count, current.total));
    const configurations = [
      { decay: 18, momentum: 0.5, scenario: "low" },
      { decay: 35, momentum: 1, scenario: "mid" },
      { decay: 65, momentum: 1.5, scenario: "hi" }
    ];
    const projections = YEARS.map((year) => {
      const elapsed = year - current.year;
      const vectors = configurations.map((config) => shares(current.race, rates, elapsed, config.decay, config.momentum,
        immigrationFactor(input.national, config.scenario, year, weight)));
      const central = roundedShares(vectors[1]);
      const ethnicVectors = configurations.map((config) => shares(ethnicCounts, ethnicRates, elapsed, config.decay, config.momentum));
      const rows = KEYS.map((key, index) => {
        const sampling = (current.moe[index] == null ? 0 : percent(current.moe[index], current.total)) + 0.05 * elapsed;
        const candidates = [central[index], baseline[index], ...vectors.map((values) => values[index])];
        return { key, label: LABELS[index], color: COLORS[index], share: central[index],
          low: clamp(Math.min(...candidates) - sampling, 0, 100), high: clamp(Math.max(...candidates) + sampling, 0, 100) };
      });
      const ethnicShares = ethnicVectors.map((values, index) => {
        const white = Math.min(values[1], vectors[index][0]);
        return [Math.min(values[0], 100 - white), white];
      });
      const ethnicity = ethnicKeys.map((key, index) => {
        const moe = index === 0 ? current.hispanicMoe : current.whiteNonHispanicMoe;
        const sampling = (validCount(moe) ? percent(moe, current.total) : 0) + 0.05 * elapsed;
        let center = Math.round(ethnicShares[1][index] * 10) / 10;
        if (index === 1) center = Math.min(center, central[0]);
        const candidates = [center, percent(ethnicCounts[index], current.total), ...ethnicShares.map((values) => values[index])];
        return { key, label: index === 0 ? "Hispanic / Latino (any race)" : "White, non-Hispanic",
          color: index === 0 ? "#ffaa00" : COLORS[0], share: center,
          low: clamp(Math.min(...candidates) - sampling, 0, 100), high: clamp(Math.max(...candidates) + sampling, 0, 100) };
      });
      return { year, rows, ethnicity, uncertainty: year >= 2070 ? "Very high uncertainty" : year >= 2050 ? "High uncertainty" : "Exploratory projection" };
    });
    return { available: true, projections, historicalSupport, censusYears: censuses.map((record) => record.year),
      current, migrationWeight: weight, migrationApplied: weight > 0 && validNational(input.national),
      asianTrend: { history: censuses.map((record) => ({ year: record.year, count: record.asian,
        share: percent(record.asian, record.total) })), annualRate: rates[3], acsShare: baseline[3] },
      supportedCategories: KEYS.filter((key, index) => ![0, 5, 6].includes(index) && support[index])
        .map((key) => LABELS[KEYS.indexOf(key)]).concat(poolSupport ? ["White / Other / Multiracial combined count"] : []),
      modelVersion: VERSION };
  }

  const api = { VERSION, YEARS, KEYS, LABELS, COLORS, load, decode, shardFor, validCurrent, validNational, modernRecords,
    annualChange, annualGrowthRate, countGrowthRate, supportedTrend, migrationWeight, immigrationFactor, roundedShares, build };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CensusRaceProjections = api;
})(globalThis);
