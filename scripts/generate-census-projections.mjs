import { createReadStream, createWriteStream } from "node:fs";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import history from "../assets/census-race-history.js";
import projections from "../assets/census-race-projections.js";
import { normalizeGeoid, estimate } from "./generate-census-profiles.mjs";

const ROOT = new URL("../", import.meta.url);
const CACHE = new URL("reports/census-projection-cache/", ROOT);
const OUTPUT = new URL("data/census-projections/", ROOT);
const ACS = "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/";
const NATIONAL = "https://www2.census.gov/programs-surveys/popproj/datasets/2023/2023-popproj/";
const RELEASE = "acs2024_5yr";

async function download(url, filename) {
  const file = new URL(filename, CACHE);
  try { await access(file); return file; } catch { /* First build only. */ }
  console.log(`Downloading ${filename}...`);
  const response = await fetch(url, { signal: AbortSignal.timeout(300000),
    headers: { "User-Agent": "UnitedStatesInteractiveMap/1.0 (public demographic scenario inputs)" } });
  if (!response.ok || !response.body) throw new Error(`Source download failed (${response.status}): ${url}`);
  const pending = new URL(`${file.href}.partial`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(pending));
  await rename(pending, file);
  return file;
}

async function eachRow(file, separator, consume) {
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  let headers;
  for await (const line of lines) {
    const cells = line.replace(/^\uFEFF/, "").split(separator);
    if (!headers) headers = new Map(cells.map((name, index) => [name.replace(/^"|"$/g, ""), index]));
    else consume(cells, headers);
  }
}

export function reader(cells, headers, table) {
  return (column, type = "E") => {
    const name = `${table}_${type}${String(column).padStart(3, "0")}`;
    if (!headers.has(name)) throw new Error(`Missing input column ${name}`);
    return estimate(cells[headers.get(name)]);
  };
}

export function combine(values, moe = false) {
  if (values.some((value) => value == null)) return null;
  return moe ? Math.round(Math.sqrt(values.reduce((total, value) => total + value * value, 0)))
    : values.reduce((total, value) => total + value, 0);
}

export function raceInput(get) {
  const pairs = Array.from({ length: 7 }, (_, index) => [index + 3, index + 13]);
  return [get(1), ...pairs.map((pair) => combine(pair.map((column) => get(column)))),
    ...pairs.map((pair) => combine(pair.map((column) => get(column, "M")), true)),
    get(12), get(12, "M"), get(3), get(3, "M"), ...Array(8).fill(null)];
}

export function parseNational(cells, headers, series) {
  for (const key of ["RACE_HISP", "SEX", "YEAR", "TOTAL_NIM"]) if (!headers.has(key)) throw new Error(`Missing national column ${key}`);
  if (cells[headers.get("RACE_HISP")] !== "4" || cells[headers.get("SEX")] !== "0") return;
  const year = Number(cells[headers.get("YEAR")]);
  const value = Number(cells[headers.get("TOTAL_NIM")]);
  if (year >= 2023 && year <= 2060 && Number.isFinite(value) && value > 0) series[year] = value;
}

export async function build() {
  await mkdir(CACHE, { recursive: true });
  const sourceManifest = JSON.parse(await readFile(new URL("data/census-race-history/manifest.json", ROOT), "utf8"));
  const candidates = new Set();
  for (const path of sourceManifest.files) {
    if (["140", "150", "500", "610", "620", "795"].includes(path.slice(0, 3))) continue;
    const shard = JSON.parse(await readFile(new URL(`data/census-race-history/${path}`, ROOT), "utf8"));
    for (const [id, area] of Object.entries(shard)) {
      const modern = projections.modernRecords(area.records.map(history.decode));
      if (modern.some((record) => record.year === 2010) && modern.some((record) => record.year === 2020)) candidates.add(id);
    }
  }
  console.log(`Reading ACS inputs for ${candidates.size.toLocaleString()} historical matches...`);
  const records = new Map();
  let raceFile = new URL("reports/census-profile-cache/acsdt5y2024-b03002.dat", ROOT);
  try { await access(raceFile); } catch { raceFile = await download(`${ACS}acsdt5y2024-b03002.dat`, "acsdt5y2024-b03002.dat"); }
  await eachRow(raceFile, "|", (cells, headers) => {
    const id = normalizeGeoid(cells[headers.get("GEO_ID")]);
    if (!candidates.has(id)) return;
    const row = raceInput(reader(cells, headers, "B03002"));
    if (row[0] == null || row[0] <= 0) return;
    try { projections.decode(row, { release: RELEASE, midpoint: 2022 }); records.set(id, row); } catch { /* Suppressed or inconsistent source. */ }
  });
  // Two bulk tables, never per-place API calls. Retain margins of error.
  for (const table of ["B07004D", "B05007"]) {
    const filename = `acsdt5y2024-${table.toLowerCase()}.dat`;
    await eachRow(await download(`${ACS}${filename}`, filename), "|", (cells, headers) => {
      const row = records.get(normalizeGeoid(cells[headers.get("GEO_ID")]));
      if (!row) return;
      const get = reader(cells, headers, table);
      if (table === "B07004D") {
        row.splice(19, 4, get(6), get(6, "M"), combine([get(4), get(5)]), combine([get(4, "M"), get(5, "M")], true));
      } else row.splice(23, 4, get(27), get(27, "M"), get(28), get(28, "M"));
    });
  }
  const national = {};
  for (const scenario of ["mid", "low", "hi"]) {
    national[scenario] = {};
    const filename = `np2023_d4_${scenario}.csv`;
    await eachRow(await download(`${NATIONAL}${filename}`, filename), ",", (cells, headers) => parseNational(cells, headers, national[scenario]));
  }
  if (!projections.validNational(national)) throw new Error("Incomplete national migration scenarios.");
  const shards = new Map();
  for (const [id, row] of records) {
    const path = projections.shardFor(id);
    if (!shards.has(path)) shards.set(path, {});
    shards.get(path)[id] = row;
  }
  await mkdir(OUTPUT, { recursive: true });
  let bytes = 0;
  for (const [path, rows] of shards) {
    const file = new URL(path, OUTPUT);
    await mkdir(new URL("./", file), { recursive: true });
    const text = `${JSON.stringify({ version: 1, release: RELEASE, rows })}\n`;
    bytes += Buffer.byteLength(text);
    await writeFile(file, text);
  }
  const manifest = { version: 1, modelVersion: projections.VERSION, release: RELEASE,
    years: "2020-2024", midpoint: 2022, fields: ["total", ...projections.KEYS, ...projections.KEYS.map((key) => `${key}Moe`),
      "hispanic", "hispanicMoe", "whiteNonHispanic", "whiteNonHispanicMoe", "asianAbroad", "asianAbroadMoe",
      "asianDomestic", "asianDomesticMoe", "asiaBorn", "asiaBornMoe", "asiaEnteredSince2010", "asiaEnteredSince2010Moe"],
    files: [...shards.keys()].sort(), profileCount: records.size, bytes, national,
    sources: ["https://api.census.gov/data/2024/acs/acs5/groups/B03002.html",
      "https://api.census.gov/data/2024/acs/acs5/groups/B07004D.html", "https://api.census.gov/data/2024/acs/acs5/groups/B05007.html",
      "https://www.census.gov/data/datasets/2023/demo/popproj/2023-popproj.html"],
    notes: "Inputs, not official local projections. Race totals include Hispanic residents; ethnicity is separate. ACS period midpoint 2022. Migration arrivals are gross, not net. National Asian NIM scenarios end in 2060; held at their 2060 index thereafter. Runtime trend screening may withhold projections." };
  await writeFile(new URL("manifest.json", OUTPUT), `${JSON.stringify(manifest)}\n`);
  console.log(`Saved ${records.size.toLocaleString()} inputs in ${shards.size} shards (${(bytes / 1e6).toFixed(1)} MB).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await build();
