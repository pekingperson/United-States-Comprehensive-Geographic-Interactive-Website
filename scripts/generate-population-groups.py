"""Build the Canadian-style group estimates without changing the U.S. race tables."""
import gzip
import json
from collections import Counter, defaultdict
from math import floor

from census_detail import DATA, read_json
import jewish_population
from population_group_sources import CACHE, add_to, inputs, prepare, profile_totals, races, source_table

OUT = DATA / "population-groups"
US = "01000US"
# Flags in position 10 of each published row.
PARTIAL_ASIAN, PARTIAL_MENA, TRACTS, REGIONAL = 1, 2, 4, 8


def ratio(a, b):
    return a / b if b else 0


def apportioned(counts, target):
    """Largest remainders, preserving the selected area's exact denominator."""
    total = sum(counts)
    if not total and target:
        raise ValueError("Cannot apportion a positive count without weights")
    scaled = [target * ratio(x, total) for x in counts]
    result = list(map(floor, scaled))
    order = sorted(range(len(result)), key=lambda i: result[i] - scaled[i])
    for i in order[:target - sum(result)]:
        result[i] += 1
    return result


def group_asian(counts):
    east, south, southeast, hmong, vietnamese = counts
    return [east + vietnamese, south, southeast + hmong]


def asian_acs(row):
    # B02015_E001 is the Asian-alone universe, including unclassified responses.
    a = [0, *row]
    return [a[2] + sum(a[4:10]), sum(a[21:29]), sum(a[10:19]) + a[20], a[3], a[19]]


def parent(geoid):
    level, code = geoid[:3], geoid[7:]
    if level == "150":
        return "14000US" + code[:11]
    if level in ("140", "060"):
        return "05000US" + code[:5]
    if level in ("050", "160", "500", "610", "620", "795", "970"):
        return "04000US" + code[:2]
    return US


def profile_row(base, mix):
    """Asian region shares of NH Asian, MENA share of NH White and provenance flags."""
    total, latino, white, black, native, asian = base
    east, south, southeast, middle, flags = mix[:5]
    mena = min(white, round(white * middle))
    e, s, se, unknown = apportioned([east, south, southeast, max(0, 1-east-south-southeast)], asian)
    other = total - latino - white - black - native - asian + unknown
    result = [e, s, se, white - mena, black, mena, native, latino, other, asian, flags]
    if min(result) < 0 or sum(result[:9]) != total:
        raise ValueError(f"Invalid group estimates {base} {mix}")
    return result


def weighted(mix, white, asian):
    return [x * asian for x in mix[:3]] + [white * mix[3], white, asian]


def unweight(values):
    east, south, southeast, middle, white, asian = values
    return [ratio(east, asian), ratio(south, asian), ratio(southeast, asian), ratio(middle, white), TRACTS]


def prior_mix(geoid, mixes):
    return mixes.get(parent(geoid), mixes[US])


def dhca_mix(detail, base, all_asian, previous, prior, limited=True):
    """Fit released totals first, then estimate only missing components.
    In substate geographies the release thresholds are 94 (regional) and 22
    (detailed). Child counts can be present even when a region is suppressed.
    """
    white = base[2]
    flags = 0
    mena = detail.get(1071)
    if mena is None:
        reported = sum(detail.get(i, 0) for i in range(1072, 1099))
        mena = max(reported, min(93 if limited else white, prior[3] * white))
        if white:
            flags |= PARTIAL_MENA
    middle = min(1, ratio(mena, white))
    if not all_asian:
        return [0, 0, 0, middle, flags, [0] * 5]
    # The 2010 PCT5 vector also has separate Hmong and Vietnamese cells.
    if previous and sum(previous):
        e, s, se, h, v = previous
        pattern = [e + h, s, se + v, h, v]
    else:
        pattern = prior[5] if prior and len(prior) > 5 else [1, 1, 1, 0, 0]
        if any(code not in detail for code in (3764, 3781, 3793, 3766, 3804)):
            flags |= REGIONAL
    east, south, southeast, hmong, viet = pattern
    weights = [east, south, southeast]
    codes = [3764, 3781, 3793]
    parts = [sum(detail.get(j, 0) for j in children) for children in
             (range(3765, 3772), range(3782, 3792), range(3794, 3806))]
    regions = [detail.get(code, parts[i]) for i, code in enumerate(codes)]
    missing = [i for i, code in enumerate(codes) if code not in detail]
    if missing:
        flags |= PARTIAL_ASIAN
        # Keep Central Asian and residual responses outside the three regions.
        rest = detail.get(3772, sum(detail.get(i, 0) for i in range(3773, 3780))) + detail.get(3807, 0)
        capacity = max(0, all_asian - rest - sum(regions))
        if not sum(weights[i] for i in missing):
            weights = prior[5][:3]
        # A released parent is never increased to absorb a different missing parent.
        for _ in range(3):
            eligible = [i for i in missing if not limited or regions[i] < 93]
            w = sum(weights[i] for i in eligible)
            if not w or capacity <= 0:
                break
            left = capacity
            for i in eligible:
                extra = capacity * weights[i] / w
                if limited:
                    extra = min(extra, 93 - regions[i])
                regions[i] += extra
                left -= extra
            capacity = left
    moves = []
    for i, code, fraction in [(0, 3766, ratio(hmong, east)), (2, 3804, ratio(viet, southeast))]:
        if code not in detail and regions[i]:
            flags |= PARTIAL_ASIAN
        cap = 21 if limited else regions[i]
        moved = detail.get(code, min(cap, max(0, regions[i] - parts[i]), fraction * regions[i]))
        moves.append(min(moved, regions[i]))
    h, v = moves
    shares = group_asian([regions[0] - h, regions[1], regions[2] - v, h, v])
    divisor = max(all_asian, sum(shares))
    return [*(n / divisor for n in shares), middle, flags, [*regions, h, v]]


def historical_totals(year, reference):
    totals, details, neighborhoods = {}, {}, {}
    pumas = races.tract_pumas(year) if year != 2000 else {}
    for counts, pct5, areas, _ in inputs(year):
        totals.update(counts)
        details.update(pct5)
        neighborhoods.update(areas)
        for tract, cells in counts.items():
            puma = pumas.get(tract)
            if puma:
                add_to(totals, puma, cells)
                if tract in pct5:
                    add_to(details, puma, pct5[tract])
    if year == 2020:
        for st in ("11", "31"):
            totals["62000US" + st + "999"] = totals["04000US" + st]
    for geoid, record in reference.items():
        if record[0] and totals[geoid][:3] != record[:3]:
            raise ValueError(f"Profile mismatch for {geoid} {year}")
    return totals, details, neighborhoods


def reconcile_middle_eastern(mixes, totals, detailed):
    """Allocate only the unpublished balance within each state, then each county.
    Keep each published regional count, and use released detailed origin counts as
    floors for unreported regional counts. Noise can make a perfect fit impossible.
    """
    families = defaultdict(list)
    for geoid in mixes:
        if geoid[:3] in ("050", "140"):
            families[parent(geoid)].append(geoid)
    for area, children in sorted(families.items()):
        if area not in mixes:
            continue
        remaining = round(mixes[area][3] * totals[area][2])
        unknown = {}
        for geoid in children:
            row, white = detailed.get(geoid, {}), totals[geoid][2]
            if not white:
                continue
            if 1071 in row:
                remaining -= min(row[1071], white)
            else:
                minimum = min(white, sum(row.get(i, 0) for i in range(1072, 1099)))
                unknown[geoid] = minimum
                remaining -= minimum
        # Allocate by remaining non-Hispanic White population subject to
        # substate thresholds, redistributing overflow from capped areas.
        while remaining > 0:
            keys = [g for g, n in unknown.items() if n < min(93, totals[g][2])]
            if not keys:
                break
            amounts = apportioned([totals[g][2] - unknown[g] for g in keys], remaining)
            for g, n in zip(keys, amounts):
                increase = min(n, min(93, totals[g][2]) - unknown[g])
                unknown[g] += increase
                remaining -= increase
        for g, n in unknown.items():
            mixes[g][3] = n / totals[g][2]


def modern_mixes(reference, totals, previous, neighborhoods):
    detailed = source_table("dhca")
    mixes, sums, place_patterns = {}, {}, {}
    # Nation, states, counties and tracts in that order, so a suppressed
    # tract can borrow the county's current mix if it lacks a local SF1 table.
    for geoid in sorted(reference):
        if geoid[:3] not in ("010", "040", "050", "140"):
            continue
        base = totals[geoid]
        prior = prior_mix(geoid, mixes) if geoid != US else None
        mixes[geoid] = dhca_mix(detailed.get(geoid, {}), base, reference[geoid][3],
                                previous.get(geoid), prior)
    reconcile_middle_eastern(mixes, totals, detailed)
    pumas = races.tract_pumas(2020)
    for tract, puma in pumas.items():
        if tract in mixes:
            base = totals[tract]
            add_to(sums, puma, weighted(mixes[tract], base[2], base[5]))
    for _, _, _, blocks in inputs(2020):
        for key, (white, asian) in blocks.items():
            tract, *targets = key.split("|")
            mix = mixes.get("14000US" + tract)
            if not mix:
                continue
            weights = weighted(mix, white, asian)
            for target in targets:
                if target in reference:
                    add_to(sums, target, weights)
                    if target.startswith("160") and asian:
                        scale = ratio(asian, reference["14000US" + tract][3])
                        add_to(place_patterns, target, [n * scale for n in mix[5]])
    for key, (_, white, asian) in neighborhoods.items():
        target, group = key.split("|")
        tract = "14000US" + group[:11]
        add_to(sums, target, weighted(mixes[tract], white, asian))
    for geoid, (_, _, _, all_asian) in reference.items():
        if geoid in mixes:
            continue
        if not reference[geoid][0]:
            mixes[geoid] = [0] * 5
            continue
        if geoid[:3] == "150":
            mixes[geoid] = [*prior_mix(geoid, mixes)[:4], TRACTS]
            continue
        if geoid in sums:
            mix = unweight(sums[geoid])
        else:
            mix = [*prior_mix(geoid, mixes)[:4], REGIONAL]
        if geoid.startswith("160"):
            # Only use a tract-weighted fallback for unavailable city-level detail.
            prior = mixes.get(parent(geoid), mixes[US])
            pattern = place_patterns.get(geoid)
            fallback = [*mix[:5], pattern if pattern and sum(pattern) else prior[5]]
            detail = detailed.get(geoid, {})
            local = dhca_mix(detail, totals[geoid], all_asian, previous.get(geoid), fallback)
            if not detail and geoid in sums:
                local[:3] = mix[:3]
                local[4] = TRACTS | PARTIAL_MENA
            mix = local
        elif geoid.startswith("252"):
            # DHC-A 250 totals combine reservation and trust land, unlike 252.
            # PCT5 on the same 252 code is preferable to the combined boundary.
            mix = dhca_mix({}, totals[geoid], all_asian, previous.get(geoid), mixes[US], False)
        mixes[geoid] = mix
    return mixes


def historic_mixes(year, reference, totals, details, neighborhoods, modern, ancestry):
    mixes = {}
    for geoid in sorted(reference):
        if geoid.startswith("N"):
            continue
        asian = totals[geoid][5]
        counts = details.get(geoid)
        flags = 0
        if counts and reference[geoid][3]:
            divisor = max(reference[geoid][3], sum(counts))
            shares = [n / divisor for n in group_asian(counts)]
        elif asian:
            shares = prior_mix(geoid, mixes)[:3]
            flags |= TRACTS if geoid.startswith("150") else REGIONAL
        else:
            shares = [0] * 3
        source = ancestry.get(geoid)
        if source is None:
            source = ancestry.get(parent(geoid))
            flags |= TRACTS if geoid.startswith("150") else REGIONAL
        if source is None:
            source = ancestry[US]
        if year == 2010:
            match = modern.get(geoid, modern.get(parent(geoid), modern[US]))
            # Interpolate the MENA share of NH White, where the historical
            # and 2020 endpoints both exist. Avoid a synthetic 2010 ACS input.
            source = (source + match) / 2
        mixes[geoid] = [*shares, source, flags]
    sums = {}
    for key, (_, white, asian) in neighborhoods.items():
        target, group = key.split("|")
        tract = "14000US" + group[:11]
        add_to(sums, target, weighted(mixes[tract], white, asian))
    mixes.update({target: unweight(values) for target, values in sums.items()})
    return mixes

def acs_rows(neighborhoods, census_2020):
    # These tables stay isolated from decennial counts and from the projection inputs.
    totals = source_table("B03002")
    details = source_table("B02015")
    ancestry = source_table("B04004")
    mixes = {}
    for geoid, cells in totals.items():
        if geoid not in details:
            continue
        row = details[geoid]
        asian = group_asian(asian_acs(row))
        flags = 0
        if row[0] or not cells[5]:
            shares = [ratio(n, row[0]) for n in asian]
        else:
            shares = prior_mix(geoid, mixes)[:3]
            flags |= REGIONAL
        middle = min(1, ratio(sum(ancestry[geoid]), cells[2]))
        mixes[geoid] = [*shares, middle, flags]
    del ancestry, details
    for geoid, cells in totals.items():
        mix = mixes.get(geoid)
        if mix is None:
            mix = [*prior_mix(geoid, mixes)[:4], TRACTS]
        yield geoid, profile_row(cells, mix)

    # Use the same block-group weights as the Place+ profile, but split each
    # group's non-Hispanic White and Asian counts using the surrounding tract.
    sums = {}
    for key, (population, _, _) in neighborhoods.items():
        target, group = key.split("|")
        geoid = "15000US" + group
        if geoid not in totals or geoid not in census_2020:
            continue
        weight = ratio(population, census_2020[geoid][0])
        mix = prior_mix(geoid, mixes)
        cells = totals[geoid]
        add_to(sums, target, weighted(mix, weight * cells[2], weight * cells[5]))
    for city in read_json(DATA / "place-plus/index.json")["cities"]:
        records = read_json(DATA / f"place-plus/{city['key']}.json")["profiles"]
        for geoid, record in records.items():
            if not record.get("acs"):
                continue
            data = record["acs"]
            counts = [data[f"B03002{i:03}"] for i in (12, 3, 4, 5, 6, 7, 8, 9)]
            total = round(data["B03002001"])
            if geoid not in sums:
                raise ValueError(f"Missing neighborhood weights: {geoid}")
            yield geoid, profile_row([total, *apportioned(counts, total)[:5]], unweight(sums[geoid]))


def stage(period, rows):
    tables = defaultdict(dict)
    for geoid, row in rows:
        tables["N" if geoid.startswith("N") else geoid[:3]][geoid] = row
    for level, items in tables.items():
        with gzip.open(CACHE / f"groups-{period}-{level}.gz", "wt", compresslevel=1) as f:
            json.dump(items, f, separators=(",", ":"))
    print(period, sum(map(len, tables.values())), tables.get("010", {}).get(US), flush=True)
    return set(tables)


def decennial_rows(reference, totals, mixes):
    for geoid, record in reference.items():
        if not record[0]:
            yield geoid, [0] * 11
        else:
            yield geoid, profile_row(totals[geoid], mixes[geoid])


def publish(periods):
    coverage = Counter()
    files = []
    for level in sorted(set().union(*periods.values())):
        buckets = defaultdict(dict)
        for period, levels in periods.items():
            if level not in levels:
                continue
            with gzip.open(CACHE / f"groups-{period}-{level}.gz", "rb") as f:
                for geoid, cells in json.load(f).items():
                    key = "N/" + geoid[1:8] if level == "N" else races.shard(geoid)
                    buckets[key].setdefault(geoid, {})[period] = cells
                    coverage[period] += 1
        for key, rows in sorted(buckets.items()):
            name = key + ".json.gz"
            file = OUT / name
            file.parent.mkdir(parents=True, exist_ok=True)
            raw = json.dumps(rows, separators=(",", ":"), sort_keys=True).encode()
            file.write_bytes(gzip.compress(raw, compresslevel=6, mtime=0))
            files.append(name)
    manifest = {"version": 1, "coverage": coverage, "files": files,
                "fields": ["eastAsian", "southAsian", "southeastAsian", "white", "black",
                           "middleEastern", "indigenous", "latinAmerican", "other", "nhAsian", "flags"]}
    (OUT / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")) + "\n", encoding="utf8")
    print(len(files), "files", coverage, flush=True)


def build():
    prepare()
    references = profile_totals()
    periods = {}
    previous = {}
    for _, details, _, _ in inputs(2010):
        previous.update(details)
    totals, _, areas = historical_totals(2020, references["2020"])
    mixes = modern_mixes(references["2020"], totals, previous, areas)
    periods["2020"] = stage("2020", decennial_rows(references["2020"], totals, mixes))
    del previous, totals
    middle_2020 = {g: mix[3] for g, mix in mixes.items()}
    del mixes
    periods["acs"] = stage("acs", acs_rows(areas, references.pop("2020")))
    del areas
    first = {}
    for geoid, share in source_table("sf3").items():
        base = references["2000"].get(geoid)
        if base and base[2]:
            first[geoid] = min(1, share * base[0] / base[2])
    for year in (2000, 2010):
        period = str(year)
        reference = references.pop(period)
        totals, details, areas = historical_totals(year, reference)
        mixes = historic_mixes(year, reference, totals, details, areas, middle_2020, first)
        periods[period] = stage(period, decennial_rows(reference, totals, mixes))
        del reference, totals, details, areas, mixes
    publish(periods)
    jewish_population.build()


if __name__ == "__main__":
    build()
