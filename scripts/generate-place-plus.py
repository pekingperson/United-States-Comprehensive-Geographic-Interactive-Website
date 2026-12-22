"""Build Place+ geometry, local directory and historical profiles using Census blocks."""
import json
import re
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from census_detail import DATA, cached, detailed, history, read_json, table_lines
import numpy as np
import shapely as shp
import shapefile
from shapely.geometry import shape

OUTPUT = DATA / "place-plus"
CITIES = read_json(Path(__file__).with_name("place-plus-cities.json"))
CROSSWALK = "https://data.cityofnewyork.us/resource/hm78-6dwm.json?%24limit=5000"
YEARS = (2000, 2010, 2020)


def save(path, obj):
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n", encoding="utf8")


def polygons(geom):
    valid = shp.make_valid(geom)
    if valid.geom_type == "GeometryCollection":
        valid = shp.union_all([g for g in valid.geoms if g.geom_type in ("Polygon", "MultiPolygon")])
    return shp.set_precision(valid, 1e-6)


def boundaries(city):
    key, code = city["key"], city["code"]
    filename = f"tl_2020_{code[:2]}_place.zip"
    path = cached("https://www2.census.gov/geo/tiger/TIGER2020/PLACE/" + filename, filename)
    with shapefile.Reader(str(path)) as places:
        i = next(i for i, rec in enumerate(places.iterRecords()) if rec.GEOID == code)
        limits = polygons(shape(places.shape(i).__geo_interface__))
    data = read_json(cached(city["download"], key + ".geojson"))
    if data.get("exceededTransferLimit"):
        raise ValueError("Incomplete city layer")
    items, geoms = [], []
    for feature in data["features"]:
        props = feature["properties"]
        if key == "sea" and props["WATER"]:
            continue
        name = props[city["label"]].strip()
        if name.isupper():
            name = name.title().replace("Mckinley", "McKinley").replace("Ohare", "O'Hare")
        token = str(props[city["field"]]) if city["field"] else name
        token = re.sub("[^A-Z0-9]", "", token.upper())
        if key == "den" and name == "Dia":
            name = "Denver International Airport"
        item = {"id": "N" + code + token, "name": name}
        if key == "nyc":
            item.update(borough=props["boroname"], nta=props["nta2020"])
        if key == "sea":
            item["aliases"] = props.get("DETL_NAMES", "")
        if key == "dc":
            item["aliases"] = props["NAME"]
        geom = polygons(shape(feature["geometry"])).intersection(limits)
        geom = polygons(geom)
        if geom.is_empty or not geom.area:
            raise ValueError(f"Empty boundary {name}")
        geoms.append(geom)
        items.append(item)
    if key == "hou":
        # The 88 Super Neighborhoods exclude some Houston territory.
        remainder = polygons(limits.difference(shp.union_all(geoms)))
        geoms.append(remainder)
        items.append({"id": "N" + code + "REST", "name": "Other Houston areas",
                      "note": "City territory outside the 88 Super Neighborhoods, including disconnected areas."})
    if len({i["id"] for i in items}) != len(items):
        raise ValueError(f"Duplicate neighborhood id in {key}")

    # Split the shared linework once. Resolve source overlaps deterministically
    # before simplifying shared edges, so both sides of a street stay aligned.
    faces = shp.get_parts(shp.polygonize([shp.union_all(shp.boundary(geoms))]))
    tree = shp.STRtree(geoms)
    parts = defaultdict(list)
    for face in faces:
        if face.area < 1e-11:
            continue
        hits = tree.query(face.representative_point(), predicate="intersects")
        if len(hits):
            parts[min(hits)].append(face)
    clean = [shp.union_all(parts[i]) for i in range(len(items))]
    if any(not x.area for x in clean):
        raise ValueError(f"Empty area after clipping {key}")
    # Preserve common edges when reducing the number of points for the web map.
    simple = shp.coverage_simplify(clean, 0.000055)
    for item, geom in zip(items, simple):
        if geom.is_empty or not geom.is_valid:
            raise ValueError(f"Invalid displayed geometry {item}")
        item["geometry"] = json.loads(shp.to_geojson(geom))
    return items, clean


def block_rows(year, abbr, codes):
    headers, table = table_lines(year, abbr)
    index = {}
    for raw in headers:
        if year == 2020:
            if raw[9:12] != b"100":
                continue
            fields = raw.split(b"|")
            if fields[29] not in codes or fields[4:6] != [b"00", b"000"]:
                continue
            index[fields[7]] = (codes[fields[29]], float(fields[93]), float(fields[92]),
                                int(fields[84]), int(fields[91]), fields[9][:12].decode())
        else:
            if raw[8:16] != b"10100000" or raw[45:50] not in codes:
                continue
            if year == 2000:
                lon, lat = int(raw[319:329]) / 1e6, int(raw[310:319]) / 1e6
            else:
                lon, lat = float(raw[347:359]), float(raw[336:347])
            index[raw[18:25]] = (codes[raw[45:50]], lon, lat, 0, 0, None)
    sep = b"|" if year == 2020 else b","
    for raw in table:
        info = index.pop(raw.split(sep, 5)[4], None)
        if not info:
            continue
        row = raw.split(sep)
        basic = history.modern_counts([v.decode() for v in row[:95]], year)
        yield info, [basic[k] for k in history.FIELDS[2:12]] + detailed(row, year)
    if index:
        raise ValueError(f"Missing block table for {year} {abbr}")


def acs_metrics(items):
    """Allocate ACS counts using 2020 population in each block-group intersection."""
    from gzip import open as open_gzip

    root = DATA / "census-profiles"
    columns = read_json(root / "manifest.json")["tables"]
    counties, races = {}, {}
    for item in items:
        totals = defaultdict(float)
        combos = np.zeros(11)
        missing = set()
        for key, population in item.pop("groups").items():
            if not population:
                continue
            county = key[:5]
            if county not in counties:
                counties[county] = (read_json(root / f"150/{county}.json")["rows"],
                                    read_json(DATA / f"census-race-history/150/{county}.json"))
            if key[:3] not in races:
                with open_gzip(DATA / f"race-combinations/150/{key[:3]}.json.gz") as fp:
                    races[key[:3]] = json.load(fp)
            rows, records = counties[county]
            geoid = "15000US" + key
            row = rows.get(geoid)
            if not row or geoid not in records:
                missing.add("B03002")
                break
            total = next((r[2] for r in records[geoid]["records"] if r[0] == 2020), 0)
            if not total:
                missing.add("B03002")
                break
            weight = population / total
            for spec, values in zip(columns, row[1:]):
                table = spec["id"]
                if table not in {"B01001", "B03002", "B15003", "B16004", "B19301"}:
                    continue
                if not values or None in values:
                    missing.add(table)
                    continue
                for column, value in zip(spec["columns"], values):
                    if table == "B19301":
                        value *= row[1][0]  # Convert per capita income back to aggregate dollars.
                    totals[column] += weight * value
            detail = races[key[:3]].get(geoid, {}).get("acs")
            if detail:
                combos += weight * np.asarray(detail)
            else:
                missing.add("C02003")
        if "B03002" not in missing and totals["B03002001"] > 0:
            totals["B19301001"] /= totals["B03002001"]
            item["acs"] = {k: round(v, 4) for k, v in totals.items() if k[:6] not in missing}
            if "C02003" not in missing and combos[0] > 0:
                item["combinations"]["acs"] = np.round(combos, 6).tolist()


def neighborhood_index(abbr):
    cities = [c for c in CITIES if c["state"].lower() == abbr]
    codes = {c["code"][2:].encode(): c["key"] for c in cities}
    profiles, trees = {}, {}
    nta = {}
    if abbr == "ny":
        nta = {i["geoid"]: i["ntacode"] for i in read_json(cached(CROSSWALK, "nyc-tracts.json"))}
    for city in cities:
        key = city["key"]
        items, shapes = boundaries(city)
        trees[key] = shp.STRtree(shapes)
        city["bounds"] = [round(n, 5) for n in shp.total_bounds(shapes)]
        profiles[key] = items
    nta_index = {item["nta"]: i for i, item in enumerate(profiles.get("nyc", []))}

    def locate(year, key, lon, lat, group):
        pos = nta_index.get(nta.get(group[:11])) if key == "nyc" and year == 2020 else None
        nearest = False
        if pos is None:
            tree = trees[key]
            point = shp.Point(lon, lat)
            hits = tree.query(point, predicate="intersects")
            nearest = not len(hits)
            pos = tree.nearest(point) if nearest else min(hits)
        item = profiles[key][pos]
        return item, nearest

    return cities, codes, profiles, locate


def generate_state(abbr):
    cities, codes, profiles, locate = neighborhood_index(abbr)
    for items in profiles.values():
        for item in items:
            item.update(sums={year: np.zeros(67, dtype=np.int64) for year in YEARS},
                        groups=defaultdict(int), land=0, units=0, blocks=0, nearest=0)
    for year in YEARS:
        for (key, lon, lat, land, units, group), values in block_rows(year, abbr, codes):
            if not values[0] and year != 2020:
                continue
            item, nearest = locate(year, key, lon, lat, group)
            item["sums"][year] += values
            if year == 2020:
                item["land"] += land
                item["units"] += units
                item["blocks"] += 1
                item["groups"][group] += values[0]
                if nearest:
                    item["nearest"] += values[0]

    for city in cities:
        key, code = city["key"], city["code"]
        geoid = "16000US" + code
        official = read_json(DATA / f"census-race-history/160/{code[:2]}.json")[geoid]
        items = profiles[key]
        for year in YEARS:
            actual = next(r[2:12] for r in official["records"] if r[0] == year)
            computed = sum(item["sums"][year] for item in items)[:10].tolist()
            if actual != computed:
                raise ValueError(f"{key} {year}: {computed} vs {actual}")
        features, rows = [], {}
        for item in items:
            mid = item["id"]
            features.append({"type": "Feature", "properties": {"full_geoid": mid}, "geometry": item.pop("geometry")})
            sums = item.pop("sums")
            item["records"] = [[year, f"sf{year}", *cells[:10].tolist(), None, None]
                               for year, cells in sums.items()]
            item["combinations"] = {year: row[10:].tolist() for year, row in sums.items()}
            item["population"] = item["records"][-1][2]
        acs_metrics(items)
        for item in items:
            rows[item["id"]] = item.copy()
            for k in ("records", "combinations", "land", "units", "blocks", "nearest", "acs"):
                item.pop(k, None)
        print(key, len(rows), "areas", sum(item["population"] for item in items), "residents",
              sum(p["nearest"] for p in rows.values()), "assigned by proximity", flush=True)
        save(OUTPUT / (key + ".json"), {"type": "FeatureCollection", "features": features, "profiles": rows})
    return {c["key"]: {"bounds": c["bounds"], "areas": profiles[c["key"]]} for c in cities}


def main():
    directory = {}
    states = sorted({c["state"].lower() for c in CITIES})
    with ProcessPoolExecutor(max_workers=3) as pool:
        for result in pool.map(generate_state, states):
            directory.update(result)
    cities = [{k: c[k] for k in ("key", "code", "name", "state", "source", "href")} for c in CITIES]
    for city in cities:
        city["bounds"] = directory[city["key"]]["bounds"]
        city["areas"] = sorted(directory[city["key"]]["areas"], key=lambda item: item["name"])
    save(OUTPUT / "index.json", {"version": 1, "cities": cities})
    places = {}
    for file in sorted((DATA / "census-profiles/160").glob("*.json")):
        for geoid, row in read_json(file)["rows"].items():
            places[geoid[7:]] = row[0]
    save(OUTPUT / "places.json", places)


if __name__ == "__main__":
    main()
