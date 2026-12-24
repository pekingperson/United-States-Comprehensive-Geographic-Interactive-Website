"""Intersect community study ZIP clusters with census blocks in the map's Place+ areas."""
import csv
import gzip
import importlib
import json
from collections import Counter, defaultdict
from pathlib import Path

import jewish_california
from census_detail import table_lines
from population_group_sources import CACHE, COLUMNS, base_counts

WHITE_OVERLAP = 0.92  # Pew's 2020 estimate for U.S. Jewish adults
BOROUGHS = {"BX": "36005", "BK": "36047", "MN": "36061", "QN": "36081", "SI": "36085"}
CITIES = {"ny": "nyc", "il": "chicago", "pa": "phl", "tx": "hou", "wa": "sea"}
# Chicago JUF, Greater Philadelphia, Houston and Seattle community studies.
# Weights are relative within each city. Sources and limitations are in the method.
CITY_ZONES = {
    "chicago": [
        ("far-north", 12, "60626 60640 60645 60659 60660"),
        ("north", 16, "60601 60610 60611 60613 60614 60618 60647 60654 60657 60664 60681"),
        ("other", 10, ""),
    ],
    "phl": [
        ("northeast", 35800, "19111 19114 19115 19116 19135 19136 19149 19152 19154"),
        ("center", 123700, "19101 19102 19103 19104 19105 19106 19107 19108 19109 19110 19112 "
         "19118 19119 19120 19121 19122 19123 19124 19125 19126 19127 19128 19129 19130 19131 "
         "19132 19133 19134 19137 19138 19139 19140 19141 19142 19143 19144 19145 19146 19147 "
         "19148 19150 19151 19153 19172"),
    ],
    "sea": [
        ("northeast", 16, "98105 98115 98125 98195"),
        ("northwest", 12, "98103 98107 98109 98117 98119 98133 98177 98199"),
        ("southeast", 17, "98108 98112 98118 98122 98144 98178"),
        ("southwest", 3, "98106 98116 98126 98136 98146"),
        ("downtown", 7, "98101 98102 98104 98121 98134 98164"),
    ],
    "hou": [
        ("core", 19574, "77005 77025 77031 77035 77071 77074 77081 77096 77401"),
        ("memorial", 5108, "77024 77042 77056 77057 77063"),
        ("central", 5966, "77002 77003 77004 77006 77007 77008 77009 77010 77019 77021 77027 77030 77046 77054 77098"),
        ("southwest", 5735, "77036 77045 77053 77085 77099 77406 77407 77459 77469 77477 77478 77479 77489 77498 77545"),
        ("west", 3634, "77041 77043 77055 77072 77077 77079 77080 77082 77083 77084 77094 77413 77449 77450 77494"),
        ("north", 7331, "77014 77016 77018 77022 77026 77028 77032 77037 77038 77039 77040 77044 "
         "77050 77060 77064 77065 77066 77067 77068 77069 77070 77073 77076 77078 77086 77088 "
         "77090 77091 77092 77093 77095 77336 77338 77339 77345 77346 77373 77375 77377 77379 "
         "77380 77381 77382 77384 77386 77388 77389 77396 77429 77433 77532"),
        ("southeast", 2933, "77011 77012 77017 77023 77033 77034 77047 77048 77051 77058 77059 77061 77062 "
         "77075 77087 77089 77504 77505 77507 77518 77523 77546 77565 77573 77581 77584 77586 77587 77598"),
        ("east", 415, "77013 77015 77020 77029 77049 77502 77503 77506 77530 77536 77562 77571"),
    ],
}


def crosswalk(abbr):
    """Number of non-Hispanic White residents by Place+ and ZIP intersection."""
    path = CACHE / f"neighborhood-zips-{abbr}.json.gz"
    if path.exists():
        with gzip.open(path) as src:
            return json.load(src)
    places = importlib.import_module("generate-place-plus")
    _, codes, _, locate = places.neighborhood_index(abbr)
    regions = defaultdict(lambda: defaultdict(Counter))
    geo, table = table_lines(2020, abbr)
    for line, record in zip(geo, table, strict=True):
        if line[9:12] != b"100":
            continue
        f = line.split(b"|")
        if f[90] == b"0" or f[4:6] != [b"00", b"000"] or f[29] not in codes:
            continue
        row = record.split(b"|", max(COLUMNS[2020]) + 1)
        if row[4] != f[7]:
            raise ValueError("Misaligned DHC block data")
        white = base_counts(row, 2020)[2]
        if not white:
            continue
        group = f[9][:12].decode()
        item, _ = locate(2020, codes[f[29]], float(f[93]), float(f[92]), group)
        parent = group[:5] if abbr == "ny" else "16000US" + item["id"][1:8]
        regions[parent][item["id"]][f[79].decode()] += white
    with gzip.open(path, "wt") as out:
        json.dump(regions, out)
    return regions


def city_crosswalks():
    # The Place+ directory's borough assignment is authoritative for neighborhoods
    # straddling county lines (notably Marble Hill). Count each neighborhood once.
    cities = {city: crosswalk(abbr) for abbr, city in CITIES.items()}
    boroughs = defaultdict(lambda: defaultdict(Counter))
    for areas in cities["nyc"].values():
        for geoid, zips in areas.items():
            boroughs[BOROUGHS[geoid[8:10]]][geoid].update(zips)
    cities["nyc"] = boroughs
    return cities


def new_york_survey(rows, county, period):
    # The 2023 Staten Island release has only a borough total. Keep the last
    # observed sub-borough distribution there and label its actual vintage.
    year = {"2000": "2002", "2010": "2011"}.get(period, "2011" if county == "36085" else "2023")
    survey = [r for r in rows if r["county"] == county and r[year]]
    total = next(int(r[year]) for r in survey if r["area"] == "total")
    zones = [(r["area"], int(r[year]), r["zip_codes"]) for r in survey if r["area"] != "total"]
    remaining = total - sum(n for _, n, _ in zones)
    if remaining <= 0:
        raise ValueError(f"Invalid UJA remainder in {county} {year}")
    return "ny" + year, [*zones, ("other", remaining, "")]


def align_survey(weights, sizes, target):
    """Apply a common odds adjustment to match a county without hard clipping
    high shares simply because the parent estimate exceeds the survey total.
    """
    if not 0 <= target <= sum(sizes.values()):
        raise ValueError("Survey parent target outside eligible population")
    # UJA counts include all Jewish residents. Use the same national overlap
    # assumption as the parent. A half-person continuity correction keeps
    # zero and full cells finite when county and survey definitions differ.
    odds = {}
    for key, weight in weights.items():
        if sizes[key]:
            overlap = min(sizes[key], weight * WHITE_OVERLAP)
            odds[key] = (overlap + 0.5) / (sizes[key] - overlap + 0.5)

    def fraction(k, factor):
        return 1 - 1 / (1 + odds[k] * factor)

    if target == sum(sizes.values()):
        return dict.fromkeys(odds, 1.0)
    low, high = 0, 1
    for _ in range(60):
        if sum(sizes[k] * fraction(k, high) for k in odds) >= target:
            break
        high *= 2
    for _ in range(60):
        mid = (low + high) / 2
        if sum(sizes[k] * fraction(k, mid) for k in odds) < target:
            low = mid
        else:
            high = mid
    return {k: fraction(k, high) for k in odds}


def allocate_zones(zones, overlaps, limits, target, distribute, *, uja=False, zcta_counts=None):
    """Fit survey totals to the eligible population, preserving the parent sum."""
    lookup, weights = {}, {}
    fallback = None
    for name, weight, codes in zones:
        weights[name] = weight
        if not codes:
            fallback = name
        for z in codes.split():
            if z in lookup:
                raise ValueError(f"Duplicate ZIP {z}")
            lookup[z] = name
    sizes = Counter()
    for area, zips in overlaps.items():
        for z, n in zips.items():
            # Split each neighborhood's eligible residents across its ZIPs.
            sizes[lookup.get(z, fallback)] += limits.get(area, 0) * n / sum(zips.values())
    if zcta_counts is not None:
        # Some survey clusters extend beyond the city. Account for the fraction
        # of each cluster in the Place+ parent rather than importing suburban totals.
        for name, _, codes in zones:
            full = sum(zcta_counts.get("86000US" + z, [0] * 4)[3] for z in codes.split())
            if full:
                weights[name] *= min(1, sizes[name] / full)
    if sizes[None]:
        # Unmatched ZIP codes get a neutral weight, never an assumed zero.
        weights[None] = sum(weights.values()) * sizes[None] / (sum(sizes.values()) - sizes[None])
    if uja:
        fractions = align_survey(weights, sizes, target)
    else:
        counts = distribute(target, weights, {k: int(sizes[k]) for k in weights})
        fractions = {k: n / sizes[k] for k, n in counts.items() if sizes[k]}
    estimates = {}
    for area, limit in limits.items():
        if not limit:
            continue
        zips = overlaps.get(area, {})
        if not zips:
            continue
        fraction = sum(n * fractions[lookup.get(z, fallback)] for z, n in zips.items()) / sum(zips.values())
        estimates[area] = limit * fraction
    # The ZIP-to-neighborhood conversion introduces fractions of a person.
    # Assign those remainders without altering the parent or exceeding any cap.
    return distribute(target, estimates, limits)


def zip_estimates(rows, period, weights, zctas, rates, scale, index, distribute, assign):
    """Apply UJA weights to New York ZIP profiles, including cross-county ZIPs."""
    by_county = defaultdict(dict)
    names = {r["county"] for r in rows}
    counts = Counter()
    for g, row in zctas.items():
        parts = weights.get(g)
        if not row[3] or not parts or names.isdisjoint(parts):
            continue
        for county, limit in distribute(row[3], parts, dict.fromkeys(parts, row[3])).items():
            if not limit:
                continue
            if county in names:
                by_county[county][g] = limit
            else:
                counts[g] += round(limit * rates[county][index] / scale)
    sources = {}
    for county, limits in by_county.items():
        source, zones = new_york_survey(rows, county, period)
        # Historical ZIPs can disappear or be reassigned. Scale the county rate
        # to the residents covered by the matched ZIPs in this release.
        target = round(sum(limits.values()) * rates[county][index] / scale)
        overlaps = {g: {g[7:]: 1} for g in limits}
        result = allocate_zones(zones, overlaps, limits, target, distribute, uja=True)
        counts.update(result)
        for g in result:
            sources[g] = source
    for g, source in sources.items():
        assign(g, counts[g], zctas[g][3], source)


def local_rates(rates, periods, table, distribute, scale, weights):
    with Path(__file__).with_name("jewish-new-york-surveys.csv").open() as f:
        uja = list(csv.DictReader(f))
    crosswalks = city_crosswalks()
    california = jewish_california.local_factors(jewish_california.intersections(), table("2020", "860"))
    surveys = {}
    for i, period in enumerate(periods):
        nbh = table(period, "N")
        cities = table(period, "160")
        counties = table(period, "050")
        zctas = table(period, "860")

        def assign(geoid, count, limit, source):
            if not 0 <= count <= limit:
                raise ValueError(f"Invalid survey estimate for {geoid}")
            if not limit:
                return
            existing = rates.get(geoid)
            if isinstance(existing, str):
                rates[geoid] = list(rates[existing])
            rates.setdefault(geoid, [None] * len(periods))[i] = round(scale * count / limit)
            if source:
                surveys.setdefault(geoid, [None] * len(periods))[i] = source

        if period in ("2020", "acs"):
            jewish_california.apply(california, rates, i, scale, weights, nbh, cities, zctas, distribute, assign)
        zip_estimates(uja, period, weights, zctas, rates, scale, i, distribute, assign)
        for city, regions in crosswalks.items():
            is_nyc = city == "nyc"
            if not is_nyc and (period == "2000" or (period == "2010" and city != "sea")):
                continue
            for parent, overlaps in regions.items():
                if is_nyc:
                    source, zones = new_york_survey(uja, parent, period)
                    white = counties["05000US" + parent][3]
                else:
                    source, zones = city, CITY_ZONES[city]
                    white = cities[parent][3]
                ref = rates[parent]
                parent_rate = rates[ref][i] if isinstance(ref, str) else ref[i]
                target = round(white * parent_rate / scale)
                limits = {g: nbh[g][3] for g in overlaps if g in nbh}
                # A few parks and industrial areas had residents in a different
                # period but no eligible 2020 blocks. Reserve their fallback first.
                if is_nyc:
                    for g, row in nbh.items():
                        if g.startswith("N3651000") and BOROUGHS[g[8:10]] == parent and g not in overlaps and row[3]:
                            count = round(row[3] * parent_rate / scale)
                            assign(g, count, row[3], None)
                            target -= count
                estimates = allocate_zones(zones, overlaps, limits, target, distribute, uja=is_nyc,
                                           zcta_counts=zctas if city == "hou" else None)
                if sum(estimates.values()) != target:
                    raise ValueError(f"Unreconciled estimates in {city} {parent} {period}")
                for g, n in estimates.items():
                    assign(g, n, limits[g], source)
    rates["surveys"] = surveys
    print(len(surveys), "profiles with local survey estimates")
