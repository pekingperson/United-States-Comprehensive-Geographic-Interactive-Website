"""Census geography + detailed race tables shared by both local data builders."""
import importlib
import json
import struct
import sys
import time
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "reports/census-import-deps/place-plus"))
history = importlib.import_module("generate-census-race-history")
CACHE = history.CACHE / "place-plus"
DATA = ROOT / "data"
STATES = {abbr: (code, name) for code, abbr, name in history.STATES}
# P3 (2000), P8 (2010 & 2020), and PL P1 (2020) have the same 71 cells.
# After the first nine cells, skip subtotals for two, three, four, five, six.
DETAIL = [i for i in range(9, 71) if i not in (9, 25, 46, 62, 69)]
START = {2000: 12, 2010: 55, 2020: 60}


def detailed(row, year):
    start = START[year]
    counts = [int(row[start + i]) for i in DETAIL]
    if min(counts) < 0 or sum(counts) != int(row[start + 8]):
        raise ValueError(f"Invalid {year} multiracial total at {row[4]}")
    return counts


def cached(url, filename):
    existing = CACHE / filename
    return existing if existing.exists() else history.download(url)


def state_segments(year, abbr, dhc_segment=5):
    ext, segment = ("dhc", dhc_segment) if year == 2020 else ("sf1", 3)
    return [f"{abbr}geo{year}.{ext}", f"{abbr}{segment:05}{year}.{ext}"]


def download_state(job, dhc_segment=5):
    """Request only the two compressed ZIP members we need, and check their CRCs."""
    year, abbr = job
    folder = STATES[abbr][1]
    base = "https://www2.census.gov/"
    url = base + (f"programs-surveys/decennial/2020/data/demographic-and-housing-characteristics-file/{folder}/{abbr}2020.dhc.zip"
                  if year == 2020 else f"census_2010/04-Summary_File_1/{folder}/{abbr}2010.sf1.zip")
    CACHE.mkdir(exist_ok=True, parents=True)
    names = state_segments(year, abbr, dhc_segment)
    for attempt in range(4):
        try:
            missing = [n for n in names if not (CACHE / (n + ".deflate")).exists()]
            if not missing:
                return
            directory = history.archive_directory(url)
            for name in missing:
                info = directory[name]
                if info["method"] != 8:
                    raise ValueError(f"Expected deflate for {name}")
                start, length = info["offset"], info["size"]
                raw = history.range_bytes(url, f"{start}-{start+length+1023}")
                n, x = struct.unpack_from("<HH", raw, 26)
                data = raw[30+n+x:30+n+x+length]
                inflater = zlib.decompressobj(-15)
                crc = 0
                for pos in range(0, length, 131072):
                    crc = zlib.crc32(inflater.decompress(data[pos:pos+131072]), crc)
                if not inflater.eof or crc != info["crc"]:
                    raise ValueError(f"Invalid CRC for {name}")
                temp = CACHE / (name + ".partial")
                temp.write_bytes(data)
                temp.replace(CACHE / (name + ".deflate"))
            print(f"Cached {year} {abbr}", flush=True)
            return
        except Exception as error:
            if attempt == 3:
                return f"{year} {abbr} {url} {error}"
            time.sleep(2 ** attempt)


def state_lines(year, abbr, segment, dhc_segment=5):
    if year == 2000:
        folder = STATES[abbr][1] if abbr != "us" else "0Final_National"
        name = abbr + ("00001" if segment else "geo") + "_uf1.zip"
        url = f"https://www2.census.gov/census_2000/datasets/Summary_File_1/{folder}/{name}"
        with zipfile.ZipFile(cached(url, name)) as archive, archive.open(archive.namelist()[0]) as src:
            yield from src
        return
    name = state_segments(year, abbr, dhc_segment)[segment]
    path = CACHE / (name + ".deflate")
    if not path.exists():
        error = download_state((year, abbr), dhc_segment)
        if error:
            raise RuntimeError(error)
    inflater = zlib.decompressobj(-15)
    tail = b""
    with path.open("rb") as fp:
        for block in iter(lambda: fp.read(131072), b""):
            lines = (tail + inflater.decompress(block)).split(b"\n")
            tail = lines.pop()
            yield from lines
    if not inflater.eof:
        raise ValueError(f"Incomplete file {path}")
    if tail:
        yield tail


def table_lines(year, abbr=None, urban=False):
    """The geography and population files are indexed by LOGRECNO."""
    if abbr:
        return state_lines(year, abbr, 0), state_lines(year, abbr, 1)
    ext = "ur1" if urban else ("dhc" if year == 2020 else "sf1")
    segment = 5 if year == 2020 else 3
    url = "https://www2.census.gov/" + (
        "programs-surveys/decennial/2020/data/demographic-and-housing-characteristics-file/National/us2020.dhc.zip"
        if year == 2020 else "census_2010/04-Summary_File_1/" + ("Urban_Rural_Update/" if urban else "") + f"National/us2010.{ext}.zip")
    names = [f"usgeo{year}.{ext}", f"us{segment:05}{year}.{ext}"]
    directory = {} if all((history.CACHE / ("archive_" + n)).exists() for n in names) else history.archive_directory(url)
    return tuple(history.archive_file(url, n, directory).open("rb") for n in names)


def read_json(file):
    return json.loads(file.read_bytes())


if __name__ == "__main__":
    jobs = [(year, abbr) for abbr in STATES for year in (2020, 2010)]
    jobs.sort(key=lambda job: job[1] not in ("ca", "ny", "il", "co", "wa", "ma", "pa", "dc"))
    with ThreadPoolExecutor(max_workers=4) as pool:
        failures = [result for result in pool.map(download_state, jobs) if result]
    if failures:
        sys.exit("\n".join(failures))
