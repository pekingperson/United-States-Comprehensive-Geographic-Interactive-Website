# Race and ethnicity projections from decennial censuses

The map uses **2020 Census counts** as its starting point for every projection. The 2010 and 2020 censuses are required. A comparable 2000 Census adds a second decade of history where available. The [census history archive](census-race-history.md) supplies all population counts. Earlier censuses have different race categories.

The arrows go directly between the 2020 Census and the 2030 projection and continue by decade through 2100. The ACS 2024 five-year estimate remains available in the dropdown. Selecting it changes only the displayed chart. ACS counts, sampling margins and migration tables play no role in eligibility, projections or ranges.

## Which areas qualify

The model accepts one complete record per census year from the archive's summary files or Missouri Census Data Center extracts. It checks the seven race counts against the total and requires both Hispanic and non-Hispanic White counts. A recorded zero is valid. Missing counts cannot substitute for zero.

- Each census used must have at least 1,000 residents. Each population total must be between 65% and 160% of the previous total. Large changes can indicate a boundary change.
- The model excludes custom merged urban areas, census tracts, block groups, congressional districts, state legislative districts and public use microdata areas. Those boundaries need a verified historical match.
- At least one of the Black, Asian, Hispanic, non-Hispanic White or combined White, Other race and Two or more races populations must have at least 100 residents in both 2010 and 2020. Its count and share must have moved in the same direction, by at least 100 people and one percentage point.
- With a comparable 2000 census, the same share must also have moved at least 0.3 percentage points in that direction during 2000–2010. The profile labels these histories **moderate historical support**. With only 2010 and 2020, the profile labels the trend **limited historical support** because only one interval is observed.

## How the map calculates shares

For each group the model computes annual log growth as `ln(count at end / count at start) / 10`. It gives 70% weight to 2010–2020 and 30% to 2000–2010. If the 2000 count is unavailable or zero, it uses 2010–2020 alone. The growth rate is capped at ±0.06 per year. When either recent count is below 100, the model holds that count constant at its 2020 value. Its share can still change.

White, Other race and Two or more races share a single growth rate based on their combined count. Their proportions within this group stay at their 2020 levels. This reduces the risk of extrapolating a change in how people reported race or how the census coded responses. The chart retains all seven race categories.

For a year `t` years after 2020, the projected count is `count2020 × exp(rate × momentum × decay × (1 − exp(−t / decay)))`. Growth gradually slows. The map divides each resulting count by the sum of the projected counts. It rounds shares to tenths of a percent using largest remainders so the seven displayed race shares add to 100%.

| Scenario | Momentum | Decay in years |
| --- | ---: | ---: |
| Slower growth | 0.5 | 18 |
| Central estimate | 1 | 35 |
| Faster growth | 1.5 | 65 |

Race totals include Hispanic residents. A separate calculation applies the same method to Hispanic residents of any race, non-Hispanic White residents and all remaining residents. The displayed non-Hispanic White share cannot exceed the total White share. The two displayed ethnicity shares together cannot exceed 100%.

## Interpreting the ranges

Each range covers the three growth scenarios and an unchanged 2020 share. Both ends widen by 0.05 percentage points per year after 2020, within 0–100%. These ranges illustrate sensitivity to the assumptions. They have no statistical confidence level. The endpoints for different groups describe different possibilities and should not be summed.

The map produces independent local scenarios. The Census Bureau has not issued these forecasts. The calculations capture migration only through its effect on past census counts. There are no additional migration forecasts, city-specific adjustments or regional targets. Future births, deaths, migration, housing constraints, changes in self-identification and annexations can all alter the outcome. Projections after 2060 are especially uncertain. Local scenarios need not add up to state or national totals.

## Example results

The following percentages are for the Asian population alone, including Hispanic residents. Only the first column of percentages is an observed census share.

| Place | 2020 Census | 2030 projection | 2050 projection | 2100 projection |
| --- | ---: | ---: | ---: | ---: |
| San Bruno, CA | 32.2% | 39.1% | 48.6% | 57.7% |
| Millbrae, CA | 52.7% | 63.0% | 74.9% | 83.7% |
| Menlo Park, CA | 17.2% | 25.1% | 38.5% | 53.5% |
| Sunnyvale, CA | 50.0% | 57.8% | 67.5% | 75.5% |
| Walnut, CA | 67.5% | 71.6% | 76.4% | 80.5% |
| San Gabriel, CA | 63.7% | 68.2% | 73.5% | 78.0% |

## Recalculating and testing

Run `npm run census-projection-data` to apply the browser's model to the local archive and update [the coverage summary](../data/census-projections/manifest.json). Model `20261220-decennial-v3` produces eight decades of results for 49,763 geographies, including 13,367 with two comparable censuses. The browser calculates each profile directly from its historical records without another download.

Run `npm run test:map` to check the model, archive coverage, chart navigation and composition constraints. These tests verify implementation and data consistency. Forecast accuracy remains uncertain.
