(function (root) {
  const VERSION = "20261220-decennial-v3";
  const YEARS = [2030, 2040, 2050, 2060, 2070, 2080, 2090, 2100];
  const KEYS = ["white", "black", "native", "asian", "pacific", "other", "multiple"];
  const LABELS = ["White", "Black", "American Indian / Alaska Native", "Asian",
    "Native Hawaiian / Pacific Islander", "Other race", "Two or more races"];
  const COLORS = ["#73b2ff", "#9fd400", "#d4a017", "#ff0000", "#00a6a6", "#996633", "#8c51b5"];
  const UNSAFE_LEVELS = new Set(["140", "150", "500", "610", "620", "795"]);
  const supportsLevel = (level) => !UNSAFE_LEVELS.has(level);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const sum = (values) => values.reduce((total, value) => total + value, 0);
  const validCount = (value) => Number.isSafeInteger(value) && value >= 0;
  const percent = (count, total) => count / total * 100;

  function modernRecords(records) {
    return records.filter((record) => [2000, 2010, 2020].includes(record.year) &&
      (record.source === `sf${record.year}` || record.source === `mcdc${record.year}`) &&
      validCount(record.total) && record.total > 0 && KEYS.every((key) => validCount(record[key])) &&
      sum(KEYS.map((key) => record[key])) === record.total &&
      validCount(record.hispanic) && validCount(record.whiteNonHispanic) &&
      record.whiteNonHispanic <= record.white && record.hispanic + record.whiteNonHispanic <= record.total)
      .sort((a, b) => a.year - b.year);
  }

  function countGrowthRate(records, key) {
    const last = records.at(-1), previous = records.at(-2);
    if (Math.min(previous[key], last[key]) < 100) return 0;
    const recent = Math.log(last[key] / previous[key]) / (last.year - previous.year);
    if (records.length < 3 || records[0][key] === 0) return clamp(recent, -0.06, 0.06);
    const older = Math.log(previous[key] / records[0][key]) / (previous.year - records[0].year);
    return clamp(0.7 * recent + 0.3 * older, -0.06, 0.06);
  }

  function supportedTrend(records, key) {
    const last = records.at(-1), previous = records.at(-2);
    const change = percent(last[key], last.total) - percent(previous[key], previous.total);
    const countChange = last[key] - previous[key];
    if (Math.abs(change) < 1 || Math.abs(countChange) < 100 || Math.min(last[key], previous[key]) < 100) return false;
    if (Math.sign(change) !== Math.sign(countChange)) return false;
    if (records.length === 2) return true;
    const earlier = percent(previous[key], previous.total) - percent(records[0][key], records[0].total);
    return Math.sign(earlier) === Math.sign(change) && Math.abs(earlier) >= 0.3;
  }

  function shares(counts, rates, years, decay, momentum) {
    const elapsed = decay * (1 - Math.exp(-years / decay));
    const future = counts.map((count, index) => count * Math.exp(rates[index] * elapsed * momentum));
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

  function range(central, baseline, scenarios, elapsed) {
    const allowance = 0.05 * elapsed;
    return {
      low: Math.max(0, Math.min(central, baseline, ...scenarios) - allowance),
      high: Math.min(100, Math.max(central, baseline, ...scenarios) + allowance)
    };
  }

  function build(records, { geoid = "", merged = false } = {}) {
    const unavailable = (reason) => ({ available: false, reason, projections: [] });
    if (merged) return unavailable("Custom merged boundaries need a combined historical series before they can be projected.");
    if (!supportsLevel(geoid.slice(0, 3))) {
      return unavailable("These boundaries can be redrawn between censuses. A verified boundary crosswalk is needed before projecting them.");
    }
    const censuses = modernRecords(records);
    if (censuses.at(-1)?.year !== 2020 || censuses.at(-2)?.year !== 2010 ||
        new Set(censuses.map((record) => record.year)).size !== censuses.length) {
      return unavailable("Matching 2010 and 2020 censuses with comparable race and ethnicity counts are required.");
    }
    if (censuses.some((record) => record.total < 1000)) {
      return unavailable("The population was below 1,000 in at least one census.");
    }
    for (let i = 1; i < censuses.length; i += 1) {
      const ratio = censuses[i].total / censuses[i - 1].total;
      if (ratio < 0.65 || ratio > 1.6) return unavailable("A large population discontinuity needs review for annexation or boundary changes before extrapolating.");
    }

    // A shift within these three categories can reflect the change in race coding in 2020.
    // Fit one rate for their combined count, preserving their separate 2020 proportions.
    const fitted = censuses.map((record) => ({ ...record,
      classificationPool: record.white + record.other + record.multiple,
      remainingEthnicity: record.total - record.hispanic - record.whiteNonHispanic }));
    const trendKeys = ["classificationPool", "black", "asian", "hispanic", "whiteNonHispanic"];
    if (!trendKeys.some((key) => supportedTrend(fitted, key))) {
      return unavailable("No sufficiently clear local trend was found in the decennial census counts.");
    }

    const base = fitted.at(-1);
    const raceCounts = KEYS.map((key) => base[key]);
    const poolRate = countGrowthRate(fitted, "classificationPool");
    const rates = KEYS.map((key) => ["white", "other", "multiple"].includes(key) ? poolRate : countGrowthRate(fitted, key));
    const ethnicKeys = ["hispanic", "whiteNonHispanic", "remainingEthnicity"];
    const ethnicCounts = ethnicKeys.map((key) => base[key]);
    const ethnicRates = ethnicKeys.map((key) => countGrowthRate(fitted, key));
    const configurations = [
      { decay: 18, momentum: 0.5 },
      { decay: 35, momentum: 1 },
      { decay: 65, momentum: 1.5 }
    ];
    const projections = YEARS.map((year) => {
      const elapsed = year - base.year;
      const vectors = configurations.map(({ decay, momentum }) => shares(raceCounts, rates, elapsed, decay, momentum));
      const central = roundedShares(vectors[1]);
      const rows = KEYS.map((key, index) => ({
        key, label: LABELS[index], color: COLORS[index], share: central[index],
        ...range(central[index], percent(base[key], base.total), vectors.map((values) => values[index]), elapsed)
      }));

      // Ethnicity overlaps race. Reconcile each scenario with the all-White share.
      const ethnicShares = configurations.map(({ decay, momentum }, index) => {
        const values = shares(ethnicCounts, ethnicRates, elapsed, decay, momentum);
        const white = Math.min(values[1], vectors[index][0]);
        return [Math.min(values[0], 100 - white), white];
      });
      const whiteTenths = Math.min(Math.round(ethnicShares[1][1] * 10), Math.round(central[0] * 10));
      const ethnicTenths = [Math.min(Math.round(ethnicShares[1][0] * 10), 1000 - whiteTenths), whiteTenths];
      const ethnicity = ethnicKeys.slice(0, 2).map((key, index) => ({
        key, label: index === 0 ? "Hispanic / Latino (any race)" : "White, non-Hispanic",
        color: index === 0 ? "#ffaa00" : COLORS[0], share: ethnicTenths[index] / 10,
        ...range(ethnicTenths[index] / 10, percent(base[key], base.total), ethnicShares.map((values) => values[index]), elapsed)
      }));
      return { year, rows, ethnicity, uncertainty: year >= 2070 ? "Very high uncertainty" : year >= 2050 ? "High uncertainty" : "Exploratory projection" };
    });
    return { available: true, projections, censusYears: censuses.map((record) => record.year),
      historicalSupport: censuses.length === 3 ? "Moderate historical support" : "Limited historical support (two censuses)",
      asianTrend: { history: censuses.map((record) => ({ year: record.year, count: record.asian,
        share: percent(record.asian, record.total) })), annualRate: rates[3] },
      modelVersion: VERSION };
  }

  const api = { VERSION, YEARS, KEYS, LABELS, COLORS, supportsLevel, modernRecords, countGrowthRate, supportedTrend, roundedShares, build };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CensusRaceProjections = api;
})(globalThis);
