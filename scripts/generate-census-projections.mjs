import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import history from "../assets/census-race-history.js";
import projections from "../assets/census-race-projections.js";

const DATA = new URL("../data/", import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, DATA), "utf8"));

// The browser computes each profile directly from its history. Run that same
// calculation across the archive to check coverage without storing duplicate inputs.
export async function recalculate(check) {
  const archive = await readJson("census-race-history/manifest.json");
  const areas = (await readJson("urban-areas.json")).areas;
  const merged = new Set(areas.filter((area) => area.isMergedUrbanArea).map((area) => area.geoid));
  const summary = {
    version: 2, modelVersion: projections.VERSION, source: "census-race-history",
    baseYear: 2020, years: projections.YEARS, matched: 0, eligible: 0, twoCensuses: 0, byLevel: {}
  };
  for (const file of archive.files) {
    const level = file.slice(0, 3);
    if (!projections.supportsLevel(level)) continue;
    const shard = await readJson(`census-race-history/${file}`);
    for (const [geoid, area] of Object.entries(shard)) {
      if (merged.has(geoid)) continue;
      const records = area.records.filter(([year]) => year >= 2000).map(history.decode);
      if (!records.some((record) => record.year === 2010) || !records.some((record) => record.year === 2020)) continue;
      summary.matched++;
      const result = projections.build(records, { geoid });
      if (!result.available) continue;
      summary.eligible++;
      if (result.censusYears.length === 2) summary.twoCensuses++;
      summary.byLevel[level] = (summary.byLevel[level] || 0) + 1;
      check?.(geoid, result);
    }
  }
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const summary = await recalculate();
  if (!summary.eligible) throw new Error("No projections were produced. Check the census archive.");
  await writeFile(new URL("census-projections/manifest.json", DATA), JSON.stringify(summary, null, 2) + "\n");
  console.log(`Recalculated ${summary.years.length} decades for ${summary.eligible} of ${summary.matched} matched geographies.`);
}
