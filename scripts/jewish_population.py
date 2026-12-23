"""Build the optional Jewish split for the Canadian-style profile chart."""
import csv
import gzip
import json
from collections import Counter, defaultdict
from pathlib import Path

from jewish_neighborhoods import WHITE_OVERLAP, local_rates
from population_group_sources import CACHE, DATA, history, inputs, races

# American Jewish Year Book state totals, in profile order. See docs/population-groups.md.
YEARS = {"2000": "2000", "2010": "2011", "2020": "2019", "acs": "2023"}
PRRI = "https://datawrapper.dwcdn.net/rONAF/1/dataset.csv"
SCALE = 1_000_000_000
# Renamed counties, the split of Valdez-Cordova, and two former Virginia cities.
PREDECESSORS = {"02270": "02158", "46113": "46102", "02063": "02261", "02066": "02261",
                "51515": "51019", "51560": "51005"}


def table(period, level):
    with gzip.open(CACHE / f"groups-{period}-{level}.gz") as f:
        return json.load(f)


def county_shares():
    path = CACHE / "prri-county-2020.csv"
    if not path.exists():
        path = history.download(PRRI)
    with path.open(encoding="utf-8-sig") as f:
        # PRRI publishes to 0.1 percentage point. Use the midpoint of [0, 0.05)
        # for rounded zeros instead of treating these as structural zeros.
        shares = {row["FIPS-Code"]: float(row["jewish"]) or 0.025
                  for row in csv.DictReader(f, delimiter=";")}
    if len(shares) != 3142 or not all(0 < v <= 100 for v in shares.values()):
        raise ValueError("Unexpected 2020 PRRI county estimates")
    return shares


def distribute(target, weights, capacity):
    """Capped proportional allocation with largest remainders, in whole people."""
    remaining = dict(weights)
    assigned = {}
    while remaining:
        scale = target / sum(remaining.values())
        full = [k for k, w in remaining.items() if w * scale >= capacity[k]]
        if not full:
            raw = {k: w * scale for k, w in remaining.items()}
            assigned.update({k: int(v) for k, v in raw.items()})
            n = target - sum(int(v) for v in raw.values())
            for k in sorted(raw, key=lambda k: int(raw[k]) - raw[k])[:n]:
                assigned[k] += 1
            return assigned
        for k in full:
            assigned[k] = capacity[k]
            target -= capacity[k]
            del remaining[k]
    if target:
        raise ValueError("State estimate exceeds its European / White population")
    return assigned


def intersections():
    # Use 2020 DHC block intersections for boundaries without a county in their ID.
    pumas = races.tract_pumas(2020)
    parents, weights = {}, defaultdict(Counter)
    for _, _, neighborhoods, blocks in inputs(2020):
        for key, (white, _) in blocks.items():
            tract, region, division, *targets = key.split("|")
            county = tract[:5]
            if county.startswith("72") or not white:
                continue
            parents[county[:2]] = (region, division)
            puma = pumas.get("14000US" + tract)
            if puma:
                targets.append(puma)
            for geoid in targets:
                if not geoid.startswith("060"):
                    weights[geoid][county] += white
        for key, (_, white, _) in neighborhoods.items():
            geoid, block_group = key.split("|")
            if white:
                weights[geoid][block_group[:5]] += white
    return parents, weights


def rates_for_period(period, states, shares, parents):
    counties = defaultdict(dict)
    for geoid, row in table(period, "050").items():
        counties[geoid[7:9]][geoid[7:]] = row
    rates, totals = {}, Counter()
    for st, record in states.items():
        # Pew 2020 national White, non-Hispanic share among Jewish adults.
        target = round(int(record[YEARS[period]]) * WHITE_OVERLAP)
        for geoid in ("01000US", *parents[st], "04000US" + st):
            totals[geoid] += target
        capacity = {k: row[3] for k, row in counties[st].items()}
        weights = {}
        for k, row in counties[st].items():
            share = shares.get(PREDECESSORS.get(k, k))
            if share is not None and sum(row[:9]):
                weights[k] = share * sum(row[:9])
        # Boundary changes without a matching county (e.g. Connecticut planning
        # regions) use the statewide rate within the eligible population.
        matched = sum(capacity[k] for k in weights)
        average = sum(weights.values()) / matched if matched else 1
        for k, count in capacity.items():
            if count:
                weights.setdefault(k, count * average)
        assigned = distribute(target, weights, capacity)
        if sum(assigned.values()) != target:
            raise ValueError(f"Inconsistent county totals for {st}")
        for county, count in assigned.items():
            if capacity[county]:
                rates[county] = round(SCALE * count / capacity[county])
    for level in ("010", "020", "030", "040"):
        for geoid, row in table(period, level).items():
            if geoid in totals:
                rates[geoid] = round(SCALE * totals[geoid] / row[3])
    if any(r < 0 or r > SCALE for r in rates.values()):
        raise ValueError(f"Invalid population split for {period}")
    return rates


def build():
    with Path(__file__).with_name("jewish-population-states.csv").open() as f:
        states = {r["state_fips"]: r for r in csv.DictReader(f)}
    shares = county_shares()
    parents, weights = intersections()
    if set(states) != set(parents) or len(states) != 51:
        raise ValueError("Expected 50 states and DC")
    periods = [rates_for_period(p, states, shares, parents) for p in YEARS]
    rates = {code: [p.get(code) for p in periods] for code in set().union(*periods)}
    for geoid, areas in weights.items():
        if len(areas) == 1:
            # A five-digit reference avoids repeating a county's four rates.
            rates[geoid] = next(iter(areas))
        else:
            rates[geoid] = [round(sum(w * p.get(k, p["04000US" + k[:2]]) for k, w in areas.items())
                                  / sum(areas.values())) for p in periods]
    local_rates(rates, YEARS, table, distribute, SCALE, weights)
    raw = json.dumps({"rates": rates}, separators=(",", ":"), sort_keys=True).encode()
    path = DATA / "population-groups/jewish.json.gz"
    path.write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))
    print(len(rates), "Jewish split references,", path.stat().st_size, "bytes")


if __name__ == "__main__":
    build()
