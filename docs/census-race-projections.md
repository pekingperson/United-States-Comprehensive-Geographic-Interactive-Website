# Race / ethnicity projections: exploratory local scenarios

When a geography passes the trend screen, the Race & Ethnicity arrows move directly between the **2020 Census** and the **2030 Projection**. The forward arrow continues by decade through 2100. The ACS 2024 5-year estimate remains available in the dropdown and supplies the starting population counts for the projections. Changing the year affects only this section.

These are **custom, conditional extrapolations, not official Census Bureau forecasts**. Numerical consistency and software tests do not establish forecast accuracy. Model parameters and ranges are explicit sensitivity assumptions, not estimated probabilities or empirically calibrated prediction intervals. The model does not separately forecast births, deaths, housing constraints, policy, intermarriage or racial identification. Results after 2060 are especially speculative. Local results are independent and do not aggregate to state/national control totals.

## Inputs and categories

- Same-geography **2000, 2010 and 2020** census population counts from the existing history archive. Both 2010 and 2020 are required; 2000 is included when available. Earlier years are not fitted because modern multiple-race and Asian/Pacific Islander categories are incompatible.
- **2020–2024 ACS 5-year**, table [B03002](https://api.census.gov/data/2024/acs/acs5/groups/B03002.html), with margins of error. It is a period estimate anchored at its **2022 midpoint**, not a count of the population on a date in 2024. The full table combines Hispanic and non-Hispanic counts for each race; approximate combined count MOEs use root-sum-of-squares.
- Local [B07004D](https://api.census.gov/data/2024/acs/acs5/groups/B07004D.html): Asian-alone residents aged 1+ who moved from abroad, another county in the same state, or another state in the prior year. These are **gross arrivals**, not net migration or proof of Asian-origin immigration.
- Local [B05007](https://api.census.gov/data/2024/acs/acs5/groups/B05007.html): Asia-born residents and those who entered the United States since 2010. These are **stocks by entry period**, not a time series of annual arrivals. Birthplace in Asia and Asian race are not interchangeable.
- [2023 national population projections, dataset 4](https://www.census.gov/data/datasets/2023/demo/popproj/2023-popproj.html): Asian-alone, both-sexes net international migration under low, main and high immigration scenarios, **2023–2060**. The [official file layout](https://www2.census.gov/programs-surveys/popproj/technical-documentation/file-layouts/2023/np2023_d4.pdf) specifies that race-specific projections end in 2060. The 2060 index is held for later local scenarios; no official 2070–2100 race series is invented. These are the **2023-vintage assumptions**, not a claim to incorporate subsequent policy changes.

Projected race categories include Hispanic residents, just like the historical census charts. The seven race shares total 100%; Hispanic origin and non-Hispanic White are separate overlapping rows. The current ACS card retains its existing mutually exclusive non-Hispanic-race-plus-Hispanic definition. A prominent note explains this difference when entering projections. Projected percentages do not overwrite actual data. Future population counts are not presented as measured facts.

## Availability screen

1. Require complete modern-category 2010 and 2020 records, a valid matching ACS release, and at least 1,000 residents in every fitted census and the ACS.
2. Withhold if the population ratio between censuses falls outside 0.65–1.60 or ACS/2020 falls outside 0.75–1.30. This flags large discontinuities, **not all boundary changes**.
3. At least one of Black, Asian, Hispanic, non-Hispanic White, or the combined White/Other/Multiracial count must have a same-direction count and share change: at least 100 people, 1 percentage point in 2010–2020, and at least 100 people in that group in 2020. If 2000 is present, the preceding share change must have the same sign and be at least 0.3 points.
4. The ACS must confirm at least half of the preceding share change and not reverse materially relative to 2020 (tolerance: max of 0.5 points and the approximate share MOE). The category's ACS MOE cannot exceed half its count. A two-census series that passes is explicitly **limited historical support**; a three-census series is **moderate historical support**, never a high-confidence forecast.
5. Reclassification between White, Other race and Two or more races cannot alone qualify an area, because changes to race questions and coding can cause substantial discontinuities. Their combined count, rather than the all-White count alone, is screened.
6. Custom merged areas are withheld. Tracts, block groups, congressional/state legislative districts and PUMAs are withheld pending a verified boundary crosswalk. Matching codes alone are insufficient for these frequently redefined boundaries. Places, county subdivisions, counties, states, nation, regions/divisions and other matched types are screened individually. Existing but unmatched/new places are not given fabricated history.

All qualifying areas use the same model. There are **no hardcoded coastal, rural, state, racial-destination or city overrides**. Shared geography codes in other types still do not prove constant boundaries; the UI retains that warning. Future work should use harmonized boundaries and backtest with held-out censuses before treating results as decision-grade forecasts.

## Calculation

For each fitted population count, compute **annualized log growth**: `log(laterCount / earlierCount) / yearsBetween`. With three censuses, weight 2010–2020 at **0.7** and 2000–2010 at **0.3**; with two, use the latest interval. Skip the older interval if its starting count is zero. Blend that historical rate **50/50** with `log(ACS_count / 2010_count) / (2022 − 2010)`, and cap the result at **−6% to +6% per year**. The ACS comparison spans a full interval; it is not a noisy two-year growth estimate. These weights remain explicit sensitivity assumptions, not fitted probabilities.

The exponential projection needs a log rate. Dividing historical absolute gains by today's already-larger count, as the first version did, understated sustained compound growth. Similarly, a lower ACS count than the 2020 census should not automatically erase growth since 2010. Groups with fewer than 100 people in 2010, 2020 or the ACS, missing MOEs, or an ACS MOE above half the count get zero independent growth. A material ACS reversal **relative to 2010**, opposite the historical count trend by more than the ACS count MOE, also gets zero independent growth. The earlier 35% fallback and abrupt ACS-versus-2020 switch are removed; the longer-interval blend incorporates the newer evidence instead. Area-level availability still requires at least one clear, ACS-supported share trend. A zero independent rate can still produce a changing percentage when other groups grow.

### Classification safeguard

The Census Bureau cautions that [2020 race-question and coding changes](https://www.census.gov/newsroom/press-releases/2021/population-changes-nations-diversity.html) especially affect comparisons of White, Some Other Race and Multiracial populations. Its [ACS comparison guidance](https://www.census.gov/programs-surveys/acs/guidance/comparing-acs-data/2024.html) also warns about differences in instruments, processing and population controls. A large classification shift must not be repeatedly compounded as though it were recurring net demographic growth.

Fit the **combined White + Other race + Two or more races count**, then give those three categories that common growth rate, retaining their **latest ACS internal proportions**. The combined count changes relative to other groups; the three identities keep separate labels and are never relabeled as White. Pool MOEs use root-sum-of-squares; a missing component MOE leaves the pool MOE missing. This is a conservative assumption about an unresolved measurement break, not a claim to have harmonized historical race responses or to know future self-identification. It also does not remove every classification difference affecting other races. Future harmonized data should replace this safeguard.

### Future shares

For horizon `t = targetYear − 2022`, effective elapsed years are `d × (1 − exp(−t/d))`. Project each count as `ACS_count × exp(rate × effectiveYears × momentum × migrationFactor)`, then normalize the seven counts to shares. Central assumptions are **d = 35 years, momentum = 1**; slower assumptions are **18 years, 0.5**; faster assumptions are **65 years, 1.5**. This prevents unbounded linear percentages or negative populations. Zero baselines are not replaced by invented positive counts. Display rounding uses largest remainders so the seven displayed race percentages also total 100.0%.

Hispanic, non-Hispanic White and remaining population use the same log-rate method as a separate partition, then are reconciled so non-Hispanic White cannot exceed all-White, and Hispanic plus non-Hispanic White cannot exceed 100%. The remaining group's sampling screen uses the root-sum-of-squares of the two ethnicity count MOEs with the total treated as fixed; this is an approximation, not a formal confidence test.

### Revision checks

Model `20261022-count-trends-v2` fixes the current-count denominator, abrupt short-interval freeze, and repeated classification-shift extrapolation. It does not add a California, Peninsula, San Gabriel Valley or Asian-share target. For example, the bundled inputs produce these central Asian shares (race alone, including Hispanic residents):

| Geography | Latest ACS | 2030 | 2050 | 2100 |
| --- | ---: | ---: | ---: | ---: |
| Millbrae, CA | 48.2% | 54.3% | 64.3% | 73.0% |
| Menlo Park, CA | 19.1% | 26.3% | 41.9% | 58.9% |
| Walnut, CA | 69.4% | 72.6% | 77.6% | 81.7% |
| San Gabriel, CA | 60.0% | 62.0% | 65.4% | 68.5% |

These are reproducible scenario outputs, not external forecasts or accuracy benchmarks. Some locations do not increase under the revision: recent counts and the composition of the remaining population still matter. The profile's expanded explanation shows the local historical Asian counts/shares, ACS baseline, and fitted starting growth rate.

### Migration adjustment

Do **not** add gross arrivals to census count growth: that would double-count migration already represented in the observed trend. Only the Asian trend is adjusted for a *change* in national immigration assumptions, with a maximum **0.35 sensitivity weight**:

`weight = 0.35 × max(0, 1 − abroadMOE/abroad) × min(1, AsiaRecent/AsianCount) × min(1, abroad/annualAsianCountChange)`.

Require positive historical Asian count growth, at least 20 arrivals from abroad, and arrival/recent-Asia-stock estimates greater than their MOEs; otherwise weight is zero. A location with reliable recent immigration connections can respond more to national immigration assumptions. A place without those data does not receive a guessed regional uplift. Domestic arrivals are shown as supporting context only: outflows are unavailable, so a domestic **net** migration adjustment is not invented.

For each future year and low/main/high scenario, average national Asian net migration from 2023 to that year (capped at 2060), divide by the national main-series 2023 value and bound this ratio to **0.5–1.5**. The multiplier is `1 + weight × (ratio − 1)`. Thus even at maximum weight the migration effect is bounded to ±17.5% of the local Asian growth rate. Other racial/ethnic groups use their measured local count trends without a separate international-migration adjustment.

### Ranges

For each category, take the envelope of slower, central, faster and unchanged-composition shares. Widen by the approximate ACS count-MOE/population percentage and a structural sensitivity allowance of **±0.05 percentage points per horizon year**. Clamp to 0–100%. These marginal bounds are not a coherent single population composition and should not be summed. They are **not confidence intervals**, do not cover every possible future, and are not a guarantee of any outcome.

## Build and operation

Run `npm run census-projection-data`. The generator reuses the cached B03002 bulk table, downloads two additional ACS bulk tables and three public national scenario CSVs, and writes small same-origin shards to `data/census-projections/`. Download caches under `reports/census-projection-cache/` are ignored. No API key or external runtime service is required. Missing values stay missing; suppressed estimates are never zero-filled. The archive stores **inputs**, not millions of repeated future-year rows. Projections are computed only for the selected geography.

Failures in projection downloads leave actual Census/ACS profiles and historical arrows working, with a separate retry control. Stale async responses cannot overwrite another profile. All HTML variants load the helper before the application.

Run `npm run test:map` for model, archive, navigation, missing-data, sampling-error, category-consistency and request-failure tests. Tests validate implementation and data integrity, **not real-world forecast accuracy**.
