"""Build on-demand race-combination tables. Run after the profile and history builders."""
import csv
import gzip
import json
import re
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from zipfile import ZipFile

from census_detail import DATA, START, STATES, cached, detailed, history, read_json, table_lines

OUTPUT = DATA / "race-combinations"
ACS = "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-c02003.dat"


def tract_pumas(year):
    folder = "rel2020" if year == 2020 else "rel"
    url = f"https://www2.census.gov/geo/docs/maps-data/data/{folder}/{year}_Census_Tract_to_{year}_PUMA.txt"
    with cached(url, f"puma{year}.txt").open(encoding="utf-8-sig") as source:
        rows = csv.reader(source)
        next(rows)
        return {"14000US" + st + county + tract: "79500US" + st + puma for st, county, tract, puma in rows}


def summary_index(geo, year, levels):
    """Only complete geographic components. LOGRECNO is local to each file."""
    result = {}
    for raw in geo:
        if year == 2020:
            if raw[9:12] not in levels:
                continue
            fields = raw.split(b"|", 9)
            if fields[4:6] != [b"00", b"000"]:
                continue
            code = fields[8].decode("ascii")
            match = re.fullmatch(r"(\d{3})[A-Z0-9]{2}00US([0-9RT]*)", code)
            if match and (geoid := history.full_geoid(*match.groups())):
                result[fields[7]] = geoid
        elif raw[8:11] in levels:
            if year == 2000 and raw[8:16] == b"50000000":
                district = history.full_geoid("500", (raw[29:31] + raw[136:138]).decode())
                if district:
                    result[raw[18:25]] = district
            elif year == 2000 and raw[8:16] == b"86000000":
                geoid = history.full_geoid("860", raw[160:165].decode())
                if geoid:
                    result[raw[18:25]] = geoid
            else:
                item = history.fixed_geography(raw.decode("latin1"), year)
                if item:
                    result[raw[18:25]] = item[1]
    return result


def summary(job):
    year, abbr, urban = job
    geo, table = table_lines(year, abbr, urban)
    indexed = {b"140", b"150", b"970"}
    levels = indexed if abbr and abbr != "us" else {level.encode() for level in history.LEVELS} - indexed
    ids = summary_index(geo, year, {b"400"} if urban else levels)
    sep = b"|" if year == 2020 else b","
    out = {}
    for raw in table:
        geoid = ids.get(raw.split(sep, 5)[4])
        if geoid:
            row = raw.split(sep)
            out[geoid] = [int(row[START[year]]), *detailed(row, year)]
    if not abbr:
        geo.close()
        table.close()
    return year, abbr, out


def shard(geoid):
    # Group smaller county files to avoid thousands of extra deployed files.
    prefix = geoid[7:10] if geoid[:3] in ("140", "150") else geoid[7:9]
    return geoid[:3] + "/" + (prefix or "us")


def combination_cells(row):
    return [int(row[START[2010]]), *detailed(row, 2010)]


def additional_districts(extract=combination_cells):
    """Recover district vintages from the history archive's supplemental tables."""
    for abbr in ("az", "fl", "ga", "nv", "sc", "tx", "ut", "wa"):
        state, folder = STATES[abbr]
        name = abbr + "2010.s13.zip"
        url = f"https://www2.census.gov/census_2010/08-SF1_Congressional_Districts_113/{folder}/{name}"
        with ZipFile(cached(url, name)) as src:
            with src.open(abbr + "geo2010.s13") as geo:
                ids = {r[18:25]: "50000US" + state + r[445:447].decode()
                       for r in geo if r[8:16] == b"50000000"}
            with src.open(abbr + "000032010.s13") as table:
                for line in table:
                    geoid = ids.get(line.split(b",", 5)[4])
                    if geoid:
                        row = line.split(b",")
                        yield geoid, extract(row)

    # Some 2010 profiles use the 2012 legislative plans. Use the Census Bureau
    # block equivalency files for those plans instead of matching on district ID alone.
    for level, chamber, states in [("610", "sldu", ("ma", "nv", "ny", "wv")),
                                   ("620", "sldl", ("md", "nh", "wv"))]:
        name = chamber + "_post2010.zip"
        url = "https://www2.census.gov/programs-surveys/decennial/rdo/mapping-files/2012/2012-state-legislative-bef/" + name
        with ZipFile(cached(url, name)) as src:
            for abbr in states:
                state = STATES[abbr][0]
                with src.open(f"{state}_{abbr.upper()}_{chamber.upper()}.txt") as records:
                    next(records)
                    assignments = {block: level + "00US" + state + district.decode()
                                   for block, district, _ in (line.split(b",", 2) for line in records)}
                geo, table = table_lines(2010, abbr)
                ids = {r[18:25]: assignments.get(r[27:32] + r[54:60] + r[61:65])
                       for r in geo if r[8:16] == b"10100000"}
                totals = {}
                for line in table:
                    geoid = ids.get(line.split(b",", 5)[4])
                    if geoid:
                        row = line.split(b",")
                        cells = extract(row)
                        if geoid not in totals:
                            totals[geoid] = [0] * len(cells)
                        for i, count in enumerate(cells):
                            totals[geoid][i] += count
                yield from totals.items()


def supplement(grouped):
    for geoid, cells in additional_districts():
        grouped[shard(geoid)][geoid].setdefault(2010, cells)
    # The 999 records for DC and Nebraska cover the entire state-equivalent.
    for state in ("11", "31"):
        geoid = "62000US" + state + "999"
        statewide = "04000US" + state
        grouped[shard(geoid)][geoid][2020] = grouped[shard(statewide)][statewide][2020]


def build():
    pumas = {year: tract_pumas(year) for year in (2010, 2020)}
    grouped = defaultdict(lambda: defaultdict(dict))
    jobs = [(2000, "us", False), (2010, None, False), (2010, None, True), (2020, None, False)]
    jobs.extend((year, abbr, False) for abbr in STATES for year in (2000, 2010, 2020))
    with ProcessPoolExecutor(max_workers=3) as pool:
        for year, abbr, counts in pool.map(summary, jobs):
            for geoid, cells in counts.items():
                grouped[shard(geoid)][geoid][year] = cells
                puma = pumas.get(year, {}).get(geoid)
                if puma:
                    entry = grouped[shard(puma)][puma].setdefault(year, [0] * len(cells))
                    for i, cell in enumerate(cells):
                        entry[i] += cell
            if year == 2020:
                print(abbr or "National", len(counts), flush=True)

    supplement(grouped)

    # C02003 covers residents of any Hispanic origin. It has its own denominator,
    # distinct from the non-Hispanic multiracial row in B03002.
    with cached(ACS, "c02003.dat").open(encoding="ascii") as fp:
        rows = csv.reader(fp, delimiter="|")
        header = next(rows)
        fields = [header.index(f"C02003_E{i:03}") for i in [1, 9, *range(13, 22)]]
        for row in rows:
            match = re.fullmatch(r"(\d{3})[A-Z0-9]{2}00US([0-9A-Z-]*)", row[0])
            if not match or match[1] not in history.LEVELS.keys() | {"950", "960"}:
                continue
            geoid = match[1] + "00US" + match[2]
            if not all(row[i].isdigit() for i in fields):
                continue
            cells = [int(row[i]) for i in fields]
            if sum(cells[2:]) != cells[1] or cells[1] > cells[0]:
                raise ValueError(f"Inconsistent C02003 {geoid}")
            grouped[shard(geoid)][geoid]["acs"] = cells

    # Publish only totals matching the exact historical year and geography shown.
    coverage, missing, mismatched = Counter(), Counter(), Counter()
    archive = DATA / "census-race-history"
    valid = defaultdict(dict)
    for filename in read_json(archive / "manifest.json")["files"]:
        for geoid, area in read_json(archive / filename).items():
            key = shard(geoid)
            entry = grouped[key].get(geoid, {})
            for record in area["records"]:
                year = record[0]
                if year not in START:
                    continue
                counter = f"{geoid[:3]}:{year}"
                cells = entry.get(year)
                if not cells:
                    missing[counter] += 1
                elif cells[0] != record[2] or sum(cells[1:]) != record[9]:
                    mismatched[counter] += 1
                else:
                    valid[key].setdefault(geoid, {})[year] = cells[1:]
                    coverage[counter] += 1

    files = []
    for key, rows in grouped.items():
        for geoid, record in rows.items():
            if "acs" in record:
                valid[key].setdefault(geoid, {})["acs"] = record["acs"]
                coverage[geoid[:3] + ":acs"] += 1
        if not valid[key]:
            continue
        filename = key + ".json.gz"
        path = OUTPUT / filename
        path.parent.mkdir(exist_ok=True, parents=True)
        payload = {geoid: valid[key][geoid] for geoid in sorted(valid[key])}
        path.write_bytes(gzip.compress(json.dumps(payload, separators=(",", ":")).encode(), compresslevel=6, mtime=0))
        files.append(filename)
    manifest = {"version": 1, "files": sorted(files), "coverage": dict(sorted(coverage.items())),
                "unmatched": dict(sorted(missing.items())), "inconsistent": dict(sorted(mismatched.items()))}
    (OUTPUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf8")
    print(len(files), sum(coverage.values()), "matched. Missing", missing, "Inconsistent", mismatched)


if __name__ == "__main__":
    build()
