# Place+ boundaries and race combinations

**Place+** keeps the Census Place layer across the country. In the cities below it replaces the city polygon with local areas once the entire city file loads. **Place** still selects the whole city everywhere. Search both city and neighborhood names in Place+ or use **All of …** in a neighborhood profile to view the city totals. Each neighborhood has a shareable link, such as [Mission, San Francisco](../index.html#profile/N0667000MISSION).

## Local definitions

| City | Areas | Boundary source |
| --- | ---: | --- |
| New York | 262 | [Neighborhood tabulation areas](https://data.cityofnewyork.us/d/9nt8-h7nd) |
| Chicago | 77 | [Community areas](https://data.cityofchicago.org/d/igwz-8jzy) |
| San Francisco | 41 | [Analysis neighborhoods](https://data.sf.gov/d/j2bu-swwd) |
| Los Angeles | 114 | [Mapping L.A. neighborhoods](https://services5.arcgis.com/7nsPwEMP38bSkCjy/arcgis/rest/services/LA_Times_Neighborhoods/FeatureServer) |
| Boston | 26 | [Boston Planning Department neighborhoods](https://gis.bostonplans.org/hosting/rest/services/Hosted/Boston_Neighborhood_Boundaries/FeatureServer) |
| Denver | 78 | [Statistical neighborhoods](https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/arcgis/rest/services/ODC_ADMN_NEIGHBORHOOD_A/FeatureServer) |
| Houston | 89 | [Super neighborhoods](https://services.arcgis.com/NummVBqZSIJKUeVR/arcgis/rest/services/COH_Super_Neighborhoods_view/FeatureServer) |
| Philadelphia | 159 | [PennDOT neighborhood boundaries](https://services1.arcgis.com/jOy9iZUXBy03ojXb/arcgis/rest/services/Philadelphia_Neighborhood_Boundaries/FeatureServer) |
| Seattle | 53 | [Community reporting areas](https://catalog.data.gov/dataset/community-reporting-areas) |
| Washington, D.C. | 46 | [Neighborhood clusters](https://catalog.data.gov/dataset/neighborhood-clusters) |

These are local reporting areas. They can combine several familiar neighborhoods, split one neighborhood into multiple areas or include parks, airports and industrial land. Houston includes an additional **Other Houston areas** polygon for city territory outside the 88 Super Neighborhoods. The source URLs and identifiers are recorded in [place-plus-cities.json](../scripts/place-plus-cities.json).

## Population and history

The builder clips the local polygons to [2020 Census TIGER/Line places](https://www2.census.gov/geo/tiger/TIGER2020/PLACE/), resolves overlaps and simplifies shared edges for display. It uses the original clipped shapes for population assignment. Neighborhood IDs belong to this map and are separate from Census GEOIDs.

* The 2000, 2010 and 2020 counts use blocks inside the incorporated place on each census date, assigned by each block’s internal point. A block outside all local polygons goes to the nearest area. New York uses the [city’s tract-to-NTA assignments](https://data.cityofnewyork.us/d/hm78-6dwm) for 2020. The profiles flag 2020 residents assigned by proximity. A neighborhood without any assigned blocks has no separate population estimate.
* These are estimates for the displayed areas. The Census Bureau publishes the underlying block counts. Historical city limits, block edges and reporting practices change over time. Reusing today’s neighborhood definitions makes comparisons possible but cannot reconstruct past neighborhoods exactly.
* The headline population, housing units and land area are sums from the 2020 block records. Density uses this land area. The 2020–2024 ACS estimates use the share of a block group’s 2020 residents assigned to the neighborhood to allocate counts. Rates are calculated after summing the underlying counts. Per capita income uses estimated aggregate dollars divided by the estimated population. Missing tables are omitted. The ACS is unavailable for some small or unpopulated areas.
* Each city’s totals for population, race and Hispanic origin are checked against the [historical archive](census-race-history.md). The tests also compare every combination to the corresponding city total in all three censuses.

## Two or more races

Each decennial table contains 57 mutually exclusive combinations of two through six race categories. The map shows the largest groups first and lets you expand the remainder, including zeros. **Of all** uses the entire population. **Of mixed** uses only people reporting multiple races. Hispanic origin overlaps race and is shown separately.

* The sources are [2000 SF1 P3](https://api.census.gov/data/2000/dec/sf1/groups/P003.html), [2010 SF1 P8](https://api.census.gov/data/2010/dec/sf1/groups/P8.html) and [2020 DHC P8](https://api.census.gov/data/2020/dec/dhc/groups/P8.html). All archived records for those years are covered. Earlier censuses lack a comparable category. PUMA counts are reconstructed from census tracts. Supplemental 2010 districts use the [113th Congress summary files](https://www2.census.gov/census_2010/08-SF1_Congressional_Districts_113/) and [2012 legislative block equivalencies](https://www.census.gov/geographies/mapping-files/2012/dec/rdo/2012-state-legislative-bef.html). The importer requires agreement with both total population and the published multiracial count.
* [ACS 2024 five-year C02003](https://api.census.gov/data/2024/acs/acs5/groups/C02003.html) reports nine groups, including six specific pairs. It includes Hispanic residents. The main ACS chart uses [B03002](https://api.census.gov/data/2024/acs/acs5/groups/B03002.html) and displays Hispanic residents separately. The ACS breakdown therefore has its own denominator. For custom merged urban areas the map adds all component C02003 tables, provided every component is present.
* For [projections](census-race-projections.md), the local 2020 proportions within the multiracial population are held fixed. Multiplying by the projected multiracial share gives an illustrative split of that share. The model makes no separate forecast for each combination and uses no ACS values. If a 2020 mix is unavailable, no split can be calculated.

## Rebuilding the data

The static map serves generated files from `data/place-plus/` and `data/race-combinations/`. Neighborhood shapes and counts load one city at a time. Other profiles download compressed combination tables only when opened. Local Census downloads stay in `reports/census-history-cache/`.

With current `data/census-profiles/` and `data/census-race-history/` already available, run these commands from the project root using Python 3.10 or newer, Shapely 2.1 or newer with GEOS 3.12+, and Node 22 or newer. A full import downloads large Census archives and can take considerable time and disk space.

```powershell
python -m pip install pandas numpy "shapely>=2.1" pyshp
npm run race-combination-data
npm run place-plus-data
npm run test:map
```

To extend coverage, add a city and its GeoJSON source to `scripts/place-plus-cities.json`. Choose a stable ID field and verify that the source covers the intended city. Review any unassigned or overlapping territory, rerun the generator and tests, and update the data version in the corresponding browser module.
