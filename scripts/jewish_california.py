"""Local survey estimates for California Place+, place and ZIP profiles."""
import csv
import gzip
import importlib
import json
from collections import Counter, defaultdict
from pathlib import Path

from census_detail import state_lines
from population_group_sources import CACHE

LA = "16000US0644000"
SF = "16000US0667000"
# 2017 Bay Area Portrait, Geographic Analysis slide 4. Respondents aged
# 18–34, 35–49, 50–64, 65+. Keep the published rounding and normalize below.
NORTH = (15, 18, 33, 35)
PENINSULA = (23, 22, 32, 22)
EAST = (27, 20, 34, 18)
BAY = {"06075": (28, 19, 35, 18), "06081": PENINSULA, "06085": PENINSULA,
       "06001": EAST, "06013": EAST, "06041": NORTH, "06055": NORTH,
       "06097": NORTH, "06095": EAST}


def intersections():
    """Aggregate P12I to each county, place, neighborhood and ZCTA intersection."""
    path = CACHE / "california-age-zips.json.gz"
    if path.exists():
        with gzip.open(path) as f:
            return json.load(f)
    places = importlib.import_module("generate-place-plus")
    _, codes, _, locate = places.neighborhood_index("ca")
    cells = defaultdict(lambda: [0] * 5)
    geo = state_lines(2020, "ca", 0)
    ages = state_lines(2020, "ca", 1, dhc_segment=10)
    for raw, record in zip(geo, ages, strict=True):
        if raw[9:12] != b"100":
            continue
        f = raw.split(b"|")
        county = f[9][:5].decode()
        if (county not in BAY and county != "06037") or f[4:6] != [b"00", b"000"]:
            continue
        row = record.split(b"|", 54)
        if row[4] != f[7]:
            raise ValueError("Misaligned California P12I table")
        if not int(row[5]):
            continue
        # P12I has 23 age cells for each sex, starting at 003 and 027.
        bins = [int(a) + int(b) for a, b in zip(row[7:30], row[31:54], strict=True)]
        if sum(bins) != int(row[5]):
            raise ValueError("Invalid P12I age totals")
        nbh = ""
        if f[29] in codes:
            item, _ = locate(2020, codes[f[29]], float(f[93]), float(f[92]), f[9][:12].decode())
            nbh = item["id"]
        city = "16000US06" + f[29].decode() if f[29] and f[29] != b"99999" else ""
        counts = cells[(county, city, nbh, f[79].decode())]
        for i, (a, b) in enumerate(((0, 4), (4, 10), (10, 13), (13, 17), (17, 23))):
            counts[i] += sum(bins[a:b])
    rows = [[*k, v] for k, v in sorted(cells.items())]
    with gzip.open(path, "wt") as f:
        json.dump(rows, f)
    return rows


# Midpoints of identifiable ZIP bands on the 2011 East Bay map (Fig. 19).
# Leave unclear and unlabeled polygons to the regional age model.
EAST_BANDS = {
    1.25: "94503 94508 94509 94513 94517 94525 94531 94533 94541 94544 94553 94555 "
          "94560 94564 94571 94572 94574 94577 94578 94579 94585 94591 94601 94603 "
          "94607 94621 94801 94804 95620 95687 95688",
    3.75: "94501 94526 94530 94547 94550 94551 94558 94559 94565 94566 94567 94568 "
          "94580 94582 94583 94588 94596 94598 94602 94605 94606 94608 94609 94803 94805 94806",
    6.25: "94612",
    8.75: "94610 94611 94618 94619",
    11.25: "94704 94706",
    13.75: "94702 94703 94705 94707 94708 94709 94710",
}


def zip_weights(zctas):
    """Relative concentrations within the eligible group, on 2020 boundaries."""
    la, east = {}, {}
    with Path(__file__).with_name("jewish-los-angeles-survey.csv").open() as f:
        for row in csv.DictReader(f):
            codes = row["zip_codes"].split()
            size = sum(zctas.get("86000US" + z, [0] * 4)[3] for z in codes)
            for z in codes:
                if z in la or not size:
                    raise ValueError(f"Invalid Los Angeles cluster for {z}")
                la[z] = int(row["weight"]) / size
    for percent, codes in EAST_BANDS.items():
        for z in codes.split():
            row = zctas.get("86000US" + z)
            if row and row[3]:
                east[z] = percent / 100 * sum(row[:9]) / row[3]
    return la, east


def local_factors(rows, zctas):
    """Fit relative weights to the parent in each area. Keep LA city separate
    so the city's neighborhoods and ZIPs are consistent with its existing total.
    """
    la, east = zip_weights(zctas)
    totals = defaultdict(Counter)
    for county, _, _, _, ages in rows:
        for i, n in enumerate(ages):
            totals[county][i] += n
    factors = {}
    for county, city, nbh, z, ages in rows:
        if county == "06037":
            if z in la:
                factors[county, city, nbh, z] = ("la", la[z])
            continue
        adult = BAY[county]
        counts = totals[county]
        # Age adjustment within the county. Children keep weight one.
        base = sum(counts.values()) - counts[0]
        score = (ages[0] + sum(n * share * base / (sum(adult) * counts[i])
                              for i, (n, share) in enumerate(zip(ages[1:], adult), 1))) / sum(ages)
        factors[county, city, nbh, z] = ("bay", score)

    # Figure 19 has no usable value for some ZIPs. Preserve the total age
    # weight of the mapped subset so other areas keep their regional weights.
    mapped = defaultdict(Counter)
    for c, p, g, z, ages in rows:
        if c in ("06001", "06013", "06055", "06095") and z in east:
            mapped[c]["age"] += sum(ages) * factors[c, p, g, z][1]
            mapped[c]["map"] += sum(ages) * east[z]
    for c, p, g, z in factors:
        if c in mapped and z in east:
            factors[c, p, g, z] = ("eastbay", east[z] * mapped[c]["age"] / mapped[c]["map"])

    sums = defaultdict(Counter)
    for c, p, g, z, ages in rows:
        if (c, p, g, z) in factors:
            scope = LA if p == LA else c
            sums[scope]["size"] += sum(ages)
            sums[scope]["weighted"] += sum(ages) * factors[c, p, g, z][1]
    areas = defaultdict(Counter)
    for c, p, g, z, ages in rows:
        if (c, p, g, z) not in factors:
            continue
        source, factor = factors[c, p, g, z]
        total = sums[LA if p == LA else c]
        for geoid in (g, p if p not in (LA, SF) else "", "86000US" + z if z and z != "99999" else ""):
            if geoid:
                part = areas[geoid, c]
                part["weighted"] += sum(ages) * factor * total["size"] / total["weighted"]
                part[source] += sum(ages)
    return areas


def apply(areas, rates, index, scale, weights, nbh, cities, zctas, distribute, assign):
    """Blend county portions and retain the ordinary rate outside coverage."""
    estimates = defaultdict(float)
    sources = defaultdict(Counter)
    for (g, county), part in areas.items():
        overlap = weights[g][county]
        covered = sum(part[k] for k in ("la", "eastbay", "bay"))
        if not 0 < covered <= overlap:
            raise ValueError(f"Invalid block intersection for {g}, {county}")
        estimates[g] += (part["weighted"] - covered) * rates[county][index] / scale
        for k in ("la", "eastbay", "bay"):
            sources[g][k] += part[k]

    by_city = defaultdict(dict)
    for g, delta in estimates.items():
        table = nbh if g.startswith("N") else cities if g.startswith("160") else zctas
        if g not in table or not table[g][3]:
            continue
        limit = table[g][3]
        parts = weights[g]
        total = sum(parts.values())
        baseline = sum(w * rates[c][index] / scale for c, w in parts.items())
        value = limit * (baseline + delta) / total
        if g.startswith("N"):
            by_city["16000US" + g[1:8]][g] = value
        elif sum(sources[g].values()) >= total / 2:
            source = sources[g].most_common(1)[0][0]
            assign(g, min(limit, round(value)), limit, source)
    for parent, values in by_city.items():
        limits = {g: nbh[g][3] for g in values}
        county = rates[parent]
        target = round(cities[parent][3] * rates[county][index] / scale)
        result = distribute(target, values, limits)
        if sum(result.values()) != target:
            raise ValueError(f"Unreconciled estimates in {parent}")
        for g, count in result.items():
            assign(g, count, limits[g], sources[g].most_common(1)[0][0])
