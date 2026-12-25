"""Cache period-specific Census inputs and block intersections for population groups."""
import gzip
import importlib
import json
import re
from concurrent.futures import ProcessPoolExecutor
from zipfile import ZipFile

from census_detail import DATA, STATES, history, read_json, table_lines

races = importlib.import_module("generate-race-combinations")
CACHE = history.CACHE / "population-groups"
YEARS = (2000, 2010, 2020)
# Detailed DHC-A "alone" iterations, separate from the 1071 MENA total.
CAUCASUS = (1006, 1008, 1030)  # Armenian, Azerbaijani, Georgian
# T01001 "alone" -> "alone or in any combination". Use a paired count only
# when the Bureau explicitly marked the corresponding cell X, never for an
# absent table. This includes the two groups moved across Asian regions.
ASIAN_PAIRS = {3764: 3821, 3772: 3829, 3781: 3838, 3793: 3850, 3807: 3864,
               3766: 3823, 3804: 3861}
CITY_STATES = {c["state"].lower() for c in read_json(DATA / "place-plus/index.json")["cities"]}
# Return total, Hispanic (all races), then non-Hispanic White, Black, AIAN and Asian alone.
COLUMNS = {2000: (83, 84, 87, 88, 89, 90), 2010: (16, 25, 18, 19, 20, 21),
           2020: (21, 30, 23, 24, 25, 26)}


def base_counts(row, year):
    cells = [int(row[i]) for i in COLUMNS[year]]
    if sum(cells[1:]) > cells[0] or min(cells) < 0:
        raise ValueError(f"Invalid race by Hispanic origin total {year} {row[4]}")
    return cells


def add_to(totals, key, cells):
    if key not in totals:
        totals[key] = list(cells)
    else:
        for i, count in enumerate(cells):
            totals[key][i] += count


def pct5_lines(year, abbr, urban):
    folder = STATES[abbr][1] if abbr and abbr != "us" else "National"
    base = "https://www2.census.gov/"
    if year == 2000:
        if folder == "National":
            folder = "0Final_National"
        path = history.download(base + f"census_2000/datasets/Summary_File_1/{folder}/{abbr}00012_uf1.zip")
        with ZipFile(path) as archive, archive.open(archive.namelist()[0]) as f:
            yield from f
    else:
        ext = "ur1" if urban else "sf1"
        prefix = "Urban_Rural_Update/" if urban else ""
        name = f"{abbr or 'us'}000152010.{ext}"
        url = base + f"census_2010/04-Summary_File_1/{prefix}{folder}/{abbr or 'us'}2010.{ext}.zip"
        path = history.CACHE / ("archive_" + name)
        if not path.exists():
            path = history.archive_file(url, name, history.archive_directory(url))
        with path.open("rb") as f:
            yield from f


def asian_counts(row, year):
    # SF1 PCT5. Keep Hmong and Vietnamese separate until the final regrouping.
    if year == 2010:
        start, end = 176, 198
        fields = [[7, 11, 12, 18], [2, 3, 4, 15, 16, 17], [5, 6, 8, 10, 13, 14, 19], [9], [20]]
    else:
        start, end = 155, 174
        fields = [[5, 9, 10, 15], [2, 3, 13, 14], [4, 6, 8, 11, 12, 16], [7], [17]]
    counts = [0] + list(map(int, row[start:end]))
    if sum(counts[2:]) != counts[1]:
        raise ValueError(f"Invalid PCT5 at {row[4]}")
    return [sum(counts[i] for i in group) for group in fields]


def block_targets(f):
    """2020 DHC geographic header, summary level 100. Use the actual block's districts."""
    st, county = f[12], f[9][:5]
    targets = [(b"020", f[10]), (b"030", f[11]), (b"060", county + f[17]),
               (b"160", st + f[29]), (b"310", f[49]), (b"330", f[51]), (b"400", f[59]),
               (b"500", st + f[62]), (b"610", st + f[67]), (b"620", st + f[72]),
               (b"860", f[79]), (b"950", st + f[80]), (b"960", st + f[81]), (b"970", st + f[82])]
    if f[36] in (b"R", b"T") and f[35] != b"9999":
        targets.append((b"252", f[35] + f[36]))
    return b"|".join(level + b"00US" + code for level, code in targets
                     if code and not code.endswith(b"99999") and code != b"999").decode()


def collect(job):
    year, abbr, urban = job
    # v2 includes elementary and secondary districts, reservations and trust land.
    suffix = "-v2" if year == 2020 and abbr else "-urban" if urban else ""
    path = CACHE / f"{year}-{abbr or 'us'}{suffix}.json.gz"
    if path.exists():
        return path
    state = abbr and abbr != "us"
    codes = {}
    if abbr in CITY_STATES:
        places = importlib.import_module("generate-place-plus")
        _, codes, _, locate = places.neighborhood_index(abbr)
    geo, table = table_lines(year, abbr, urban)
    indexed = {b"140", b"150", b"970"}
    levels = indexed if state else {level.encode() for level in history.LEVELS} - indexed
    levels = {b"400"} if urban else levels
    totals, areas, intersections, details = {}, {}, {}, {}
    sep = b"|" if year == 2020 else b","
    ids = {}
    for raw, line in zip(geo, table, strict=True):
        if not raw.strip() and not line.strip():
            continue
        modern = year == 2020
        level = raw[9:12] if modern else raw[8:11]
        if level in levels:
            item = races.summary_index([raw], year, levels)
            if not item:
                continue
            key, geoid = next(iter(item.items()))
            ids[key] = geoid
        elif state and modern and level == b"100":
            f = raw.split(b"|")
            if f[90] == b"0" or f[4:6] != [b"00", b"000"]:
                continue
            key, group = f[7], f[9][:12].decode()
            geoid = None
        elif codes and not modern and raw[8:16] == b"10100000" and raw[45:50] in codes:
            key = raw[18:25]
            group = (raw[29:34] + raw[55:62] if year == 2000 else raw[27:32] + raw[54:61]).decode()
            geoid = None
        else:
            continue
        row = line.split(sep, max(COLUMNS[year]) + 1)
        if row[4] != key:
            raise ValueError(f"Misaligned geography {job} {key} {row[4]}")
        cells = base_counts(row, year)
        if geoid:
            totals[geoid] = cells
            continue
        if not cells[0]:
            continue
        if modern:
            # Weighted intersections for geographies without published detailed counts.
            if cells[2] or cells[5]:
                add_to(intersections, group[:11] + "|" + block_targets(f), (cells[2], cells[5]))
            city = codes.get(f[29])
            if not city:
                continue
            lon, lat = float(f[93]), float(f[92])
        else:
            city = codes[raw[45:50]]
            if year == 2000:
                lon, lat = int(raw[319:329]) / 1e6, int(raw[310:319]) / 1e6
            else:
                lon, lat = float(raw[347:359]), float(raw[336:347])
        item, _ = locate(year, city, lon, lat, group)
        add_to(totals, item["id"], cells)
        add_to(areas, item["id"] + "|" + group, (cells[0], cells[2], cells[5]))
    if not abbr:
        geo.close()
        table.close()
    if year != 2020:
        for line in pct5_lines(year, abbr, urban):
            geoid = ids.get(line.split(b",", 5)[4])
            if geoid:
                details[geoid] = asian_counts(line.split(b","), year)
    if year == 2010 and not abbr and not urban:
        for geoid, cells in races.additional_districts(lambda row: base_counts(row, 2010)):
            totals.setdefault(geoid, cells)
    temp = path.with_suffix(".part")
    with gzip.open(temp, "wt", compresslevel=2) as dest:
        json.dump([totals, details, areas, intersections], dest, separators=(",", ":"))
    temp.replace(path)
    print(path.stem, len(totals), len(details), len(intersections), flush=True)
    return path


def jobs(year):
    yield year, "us" if year == 2000 else None, False
    if year == 2010:
        yield 2010, None, True
    for abbr in sorted(STATES, key=lambda key: (key not in CITY_STATES, key)):
        yield year, abbr, False


def inputs(year):
    for job in jobs(year):
        with gzip.open(collect(job), "rb") as fp:
            yield json.load(fp)


def source_file(url):
    name = url.rsplit("/", 1)[1]
    for folder in (CACHE, DATA.parent / "reports/census-profile-cache"):
        if (folder / name).exists():
            return folder / name
    return history.download(url)


def first_ancestry():
    """2000 SF3 PCT16, first ancestry only. The denominator is the SF3 sample estimate."""
    result = {}
    for abbr, (_, folder) in [("us", ("", "0_National")), *STATES.items()]:
        url = f"https://www2.census.gov/census_2000/datasets/Summary_File_3/{folder}/{abbr}"
        levels = {key.encode() for key in history.LEVELS} if abbr == "us" else {b"140", b"150"}
        with ZipFile(history.download(url + "geo_uf3.zip")) as z, z.open(z.namelist()[0]) as f:
            ids = races.summary_index(f, 2000, levels)
        with ZipFile(history.download(url + "00021_uf3.zip")) as z, z.open(z.namelist()[0]) as f:
            for line in f:
                geoid = ids.get(line.split(b",", 5)[4])
                if geoid:
                    row = line.split(b",", 55)
                    if row[5] and int(row[5]):
                        count = sum(int(row[4+i]) for i in (7, 17, 18, 48, 50))  # includes Armenian
                        if geoid == "01000US":
                            # PHC-T-43 Table 1 first responses, codes 101, 170, 132,
                            # 133. These are grouped into other origins locally.
                            count += 5264 + 6143 + 525 + 1339
                        result[geoid] = count / int(row[5])
    return result


def extract_detail(lines):
    """Preserve the counterpart of a suppressed cell separately from an alone count."""
    keep = {str(i).encode() for i in [*CAUCASUS, *range(1071, 1099), *range(3764, 3808)]}
    pairs = {str(i).encode() for i in ASIAN_PAIRS.values()}
    result, suppressed, companion = {}, set(), {}
    for line in lines:
        _, _, raw, _, code, value, annotation = line.rstrip().split(b",")
        if code not in keep and code not in pairs:
            continue
        geoid = (raw[:3] + raw[5:]).decode()
        iteration = int(code)
        if annotation == b"X" and iteration in ASIAN_PAIRS:
            suppressed.add((geoid, ASIAN_PAIRS[iteration]))
        elif value.isdigit():
            if code in pairs:
                companion[geoid, iteration] = int(value)
            else:
                result.setdefault(geoid, {})[iteration] = int(value)
    for key in sorted(suppressed):
        if key in companion:
            geoid, iteration = key
            result.setdefault(geoid, {})[iteration] = companion[key]
    return result


def detailed_2020():
    """Detailed DHC-A T01001, including separately published proxies for X cells."""
    url = "https://www2.census.gov/programs-surveys/decennial/2020/data/detailed-dhc-a/2020-ddhc-a.zip"
    with ZipFile(source_file(url)) as archive, archive.open("ddhca_t01001.csv") as f:
        next(f)
        return extract_detail(f)


def acs_table(table, columns):
    url = ("https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/"
           f"data/5YRData/acsdt5y2024-{table.lower()}.dat")
    levels = history.LEVELS.keys() | {"950", "960"}
    with source_file(url).open("rb") as f:
        header = next(f).strip().split(b"|")
        indices = [header.index(f"{table}_E{i:03}".encode()) for i in columns]
        for line in f:
            row = line.split(b"|")
            match = re.fullmatch(rb"(\d{3})[A-Z0-9]{2}00US([0-9A-Z-]*)", row[0])
            if not match or match[1].decode() not in levels:
                continue
            if all(row[i].isdigit() for i in indices):
                yield (match[1] + b"00US" + match[2]).decode(), [int(row[i]) for i in indices]


def source_table(name):
    # Earlier extracts omitted the Caucasus columns. Keep unrelated caches.
    # v3 distinguishes withheld individual cells from entire unpublished tables.
    suffix = "-v3" if name == "dhca" else "-v2" if name in ("sf3", "B04004") else ""
    path = CACHE / (name + suffix + ".json.gz")
    if path.exists():
        with gzip.open(path, "rb") as f:
            result = json.load(f)
        if name == "dhca":
            for key, row in result.items():
                result[key] = {int(i): value for i, value in row.items()}
        return result
    if name == "sf3":
        result = first_ancestry()
    elif name == "dhca":
        result = detailed_2020()
    else:
        columns = {"B03002": [1, 12, 3, 4, 5, 6], "B02015": range(1, 36), "B04004": [6, 16, 17, 48, 50]}
        result = dict(acs_table(name, columns[name]))
    with gzip.open(path.with_suffix(".part"), "wt", compresslevel=2) as dest:
        json.dump(result, dest, separators=(",", ":"))
    path.with_suffix(".part").replace(path)
    return result


def profile_totals():
    path = CACHE / "profiles.json.gz"
    if path.exists():
        with gzip.open(path, "rb") as src:
            return json.load(src)
    root = DATA / "census-race-history"
    result = {str(y): {} for y in YEARS}

    def collect_records(items):
        for geoid, area in items.items():
            for record in area["records"]:
                if record[0] in YEARS:
                    result[str(record[0])][geoid] = [record[i] for i in (2, 10, 11, 6)]

    for filename in read_json(root / "manifest.json")["files"]:
        collect_records(read_json(root / filename))
    for city in read_json(DATA / "place-plus/index.json")["cities"]:
        collect_records(read_json(DATA / f"place-plus/{city['key']}.json")["profiles"])
    with gzip.open(path.with_suffix(".part"), "wt", compresslevel=2) as dst:
        json.dump(result, dst, separators=(",", ":"))
    path.with_suffix(".part").replace(path)
    return result


def prepare():
    CACHE.mkdir(exist_ok=True, parents=True)
    with ProcessPoolExecutor(max_workers=4) as pool:
        list(pool.map(collect, (job for year in reversed(YEARS) for job in jobs(year))))


if __name__ == "__main__":
    prepare()
