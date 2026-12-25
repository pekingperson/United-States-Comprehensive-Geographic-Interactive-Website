"""Build the Canadian-style group estimates without changing the U.S. race tables."""
import gzip
import json
from collections import Counter, defaultdict
from math import floor

from census_detail import DATA, read_json
import jewish_population
from population_group_sources import (ASIAN_PAIRS, CACHE, CAUCASUS, add_to, inputs, prepare,
                                      profile_totals, races, source_table)

OUT = DATA / "population-groups"
US = "01000US"
# Flags in position 10 of each published row.
PARTIAL_ASIAN, PARTIAL_MENA, TRACTS, REGIONAL, PAIRED_ASIAN = 1, 2, 4, 8, 16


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


def weighted(mix, white, asian, origins=()):
    return [x * asian for x in mix[:3]] + [white * mix[3], white, asian] + [white * x for x in origins]


def unweight(values):
    east, south, southeast, middle, white, asian = values
    return [ratio(east, asian), ratio(south, asian), ratio(southeast, asian), ratio(middle, white), TRACTS]


def prior_mix(geoid, mixes):
    return mixes.get(parent(geoid), mixes[US])


def fit_withheld(detail, all_asian):
    """Use paired series as bounded estimates only for individual X cells.

    T01001 pairs cover a broader population. Reserve reported alone groups
    first, including Central and Other Asian. Scale only the estimated excess
    over published subgroups if several pairs compete for the same people.
    """
    groups = {3764: range(3765, 3772), 3781: range(3782, 3792), 3793: range(3794, 3806),
              3772: range(3773, 3780), 3807: range(3808, 3820)}
    inferred = {}
    available = all_asian
    for region, children in groups.items():
        floor_count = detail.get(region, sum(detail.get(j, 0) for j in children))
        available -= floor_count
        pair = ASIAN_PAIRS[region]
        if region not in detail and pair in detail:
            inferred[region] = (floor_count, max(0, detail[pair] - floor_count))
    requested = sum(extra for _, extra in inferred.values())
    scale = min(1, ratio(max(0, available), requested))
    return {region: base + scale * extra for region, (base, extra) in inferred.items()}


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
    # A missing whole table has a release threshold. An X in a published
    # table does not. The importer retains paired counts only in the latter case.
    if any(pair in detail for pair in ASIAN_PAIRS.values()):
        detail = {**detail, **fit_withheld(detail, all_asian)}
        flags |= PAIRED_ASIAN | PARTIAL_ASIAN
    # The 2010 PCT5 vector also has separate Hmong and Vietnamese cells.
    if previous and sum(previous):
        e, s, se, h, v = previous
        pattern = [e + h, s, se + v, h, v]
    else:
        pattern = prior[5] if prior and len(prior) > 5 else [1, 1, 1, 0, 0]
        if any(code not in detail for code in (3764, 3781, 3793, 3766, 3804)):
            flags |= REGIONAL | (prior[4] & PAIRED_ASIAN if prior else 0)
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
            weights = prior[5][:3] if prior else [1, 1, 1]
            if prior:
                flags |= prior[4] & PAIRED_ASIAN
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
        room = max(0, regions[i] - parts[i])
        if code in detail:
            moved = detail[code]
        elif ASIAN_PAIRS[code] in detail:
            moved = min(room, detail[ASIAN_PAIRS[code]])
        else:
            moved = min(cap, room, fraction * regions[i])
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
    """Reconcile each DHC-A iteration separately before combining the estimates.

    1071 includes the MENA detail but excludes all three Caucasus origins. Keep
    the regional and detailed release limits separate, even for small areas.
    """
    families = defaultdict(list)
    origins = {}
    for geoid in mixes:
        if geoid[:3] in ("050", "140"):
            families[parent(geoid)].append(geoid)
        row = detailed.get(geoid, {})
        origins[geoid] = [row.get(code, 0) for code in CAUCASUS]

    # State to county, then county to tract. Statistical noise can make the
    # sum of published counts exceed the parent. Preserve those counts.
    for area, children in sorted(families.items()):
        if area not in mixes:
            continue
        for index, code in enumerate((1071, *CAUCASUS)):
            if index == 0:
                remaining = round(mixes[area][3] * totals[area][2])
                cap = 93
            else:
                remaining = origins[area][index - 1]
                cap = 21
            unknown = {}
            for geoid in children:
                row, white = detailed.get(geoid, {}), totals[geoid][2]
                if not white:
                    continue
                if code in row:
                    remaining -= min(row[code], white)
                else:
                    minimum = sum(row.get(i, 0) for i in range(1072, 1099)) if code == 1071 else 0
                    unknown[geoid] = min(white, minimum)
                    remaining -= unknown[geoid]
            while remaining > 0:
                keys = [g for g, n in unknown.items() if n < min(cap, totals[g][2])]
                if not keys:
                    break
                amounts = apportioned([totals[g][2] - unknown[g] for g in keys], remaining)
                for g, n in zip(keys, amounts):
                    increase = min(n, min(cap, totals[g][2]) - unknown[g])
                    unknown[g] += increase
                    remaining -= increase
            for g, n in unknown.items():
                if code == 1071:
                    mixes[g][3] = n / totals[g][2]
                else:
                    origins[g][index - 1] = n
                    if n:
                        mixes[g][4] |= PARTIAL_MENA
    return {g: [ratio(n, totals[g][2]) for n in counts] for g, counts in origins.items()}


def modern_mixes(reference, totals, previous, neighborhoods):
    detailed = source_table("dhca")
    mixes, sums, place_patterns = {}, {}, {}
    paired_targets = set()
    # Nation, states, counties and tracts in that order, so a suppressed
    # tract can borrow the county's current mix if it lacks a local SF1 table.
    for geoid in sorted(reference):
        if geoid[:3] not in ("010", "040", "050", "140"):
            continue
        base = totals[geoid]
        prior = prior_mix(geoid, mixes) if geoid != US else None
        mixes[geoid] = dhca_mix(detailed.get(geoid, {}), base, reference[geoid][3],
                                previous.get(geoid), prior)
    origins = reconcile_middle_eastern(mixes, totals, detailed)
    pumas = races.tract_pumas(2020)
    for tract, puma in pumas.items():
        if tract in mixes:
            base = totals[tract]
            add_to(sums, puma, weighted(mixes[tract], base[2], base[5], origins[tract]))
            if base[5] and mixes[tract][4] & PAIRED_ASIAN:
                paired_targets.add(puma)
    for _, _, _, blocks in inputs(2020):
        places = {}
        for key, (white, asian) in blocks.items():
            tract, *targets = key.split("|")
            tract = "14000US" + tract
            if tract not in mixes:
                continue
            weights = weighted(mixes[tract], white, asian, origins[tract])
            for target in targets:
                if target not in reference:
                    continue
                if asian and mixes[tract][4] & PAIRED_ASIAN:
                    paired_targets.add(target)
                if target.startswith("160"):
                    # Preserve the original place intersections. Later school
                    # district and trust-land splits otherwise change ties when
                    # fractional Asian counts are rounded to whole residents.
                    boundary = tuple(t for t in targets if t[:3] not in ("252", "950", "960"))
                    add_to(places, (tract, target, boundary), (white, asian))
                else:
                    add_to(sums, target, weights)
        for (tract, target, _), (white, asian) in places.items():
            mix = mixes[tract]
            add_to(sums, target, weighted(mix, white, asian, origins[tract]))
            if asian:
                scale = ratio(asian, reference[tract][3])
                add_to(place_patterns, target, [n * scale for n in mix[5]])
    for key, (_, white, asian) in neighborhoods.items():
        target, group = key.split("|")
        tract = "14000US" + group[:11]
        add_to(sums, target, weighted(mixes[tract], white, asian, origins[tract]))
        if asian and mixes[tract][4] & PAIRED_ASIAN:
            paired_targets.add(target)
    for geoid, (_, _, _, all_asian) in reference.items():
        if geoid in mixes:
            continue
        if not reference[geoid][0]:
            mixes[geoid] = [0] * 5
            continue
        if geoid[:3] == "150":
            prior = prior_mix(geoid, mixes)
            mixes[geoid] = [*prior[:4], TRACTS | (prior[4] & PAIRED_ASIAN if all_asian else 0)]
            origins[geoid] = origins.get(parent(geoid), origins[US])
            continue
        if geoid in sums:
            counts = sums[geoid]
            mix = unweight(counts[:6])
            if geoid in paired_targets:
                mix[4] |= PAIRED_ASIAN
            caucasus = [ratio(n, counts[4]) for n in counts[6:]]
        else:
            prior = prior_mix(geoid, mixes)
            mix = [*prior[:4], REGIONAL | (prior[4] & PAIRED_ASIAN if all_asian else 0)]
            caucasus = origins.get(parent(geoid), origins[US])
        if geoid.startswith("160"):
            # Only use a tract-weighted fallback for unavailable city-level detail.
            prior = mixes.get(parent(geoid), mixes[US])
            pattern = place_patterns.get(geoid)
            fallback = [*mix[:5], pattern if pattern and sum(pattern) else prior[5]]
            detail = detailed.get(geoid, {})
            local = dhca_mix(detail, totals[geoid], all_asian, previous.get(geoid), fallback)
            # A Caucasus-only record does not supply any Asian detail.
            if geoid in sums and all(code in CAUCASUS for code in detail):
                local[:3] = mix[:3]
                local[4] = mix[4] | PARTIAL_MENA
            white = totals[geoid][2]
            caucasus = [ratio(detail.get(code, min(21, share * white)), white)
                        for code, share in zip(CAUCASUS, caucasus, strict=True)]
            if any(code not in detail and share for code, share in zip(CAUCASUS, caucasus)):
                local[4] |= PARTIAL_MENA
            mix = local
        elif geoid.startswith("252"):
            # DHC-A 250 totals combine reservation and trust land, unlike 252.
            # PCT5 on the same 252 code is preferable to the combined boundary.
            mix = dhca_mix({}, totals[geoid], all_asian, previous.get(geoid), mixes[US], False)
        mixes[geoid] = mix
        origins[geoid] = caucasus

    # Combine only after the original MENA fallback has been calculated for
    # places and other boundaries. Otherwise those origins would enter twice.
    # ACS B04004 publishes Armenian ancestry, but has no separate Georgian or
    # Azerbaijani cell. Keep only the latter two proportions for that view.
    acs_proxy = {}
    for geoid, values in origins.items():
        armenian, azerbaijani, georgian = values
        acs_proxy[geoid] = azerbaijani + georgian
        mixes[geoid][3] = min(1, mixes[geoid][3] + armenian + acs_proxy[geoid])
    return mixes, acs_proxy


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

def acs_rows(neighborhoods, census_2020, acs_proxy):
    # The 2020 proxy flows into this view only. ACS never feeds projections.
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
        middle = min(1, ratio(sum(ancestry[geoid]), cells[2]) + acs_proxy.get(geoid, 0))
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
    mixes, acs_proxy = modern_mixes(references["2020"], totals, previous, areas)
    periods["2020"] = stage("2020", decennial_rows(references["2020"], totals, mixes))
    del previous, totals
    middle_2020 = {g: mix[3] for g, mix in mixes.items()}
    del mixes
    periods["acs"] = stage("acs", acs_rows(areas, references.pop("2020"), acs_proxy))
    del areas, acs_proxy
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
