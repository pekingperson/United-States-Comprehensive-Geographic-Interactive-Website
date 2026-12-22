# Canadian-style population groups

The second breakdown in Race & ethnicity estimates a custom set of eight groups for the selected U.S. geography. Statistics Canada [asks about population group and Indigenous identity](https://www23.statcan.gc.ca/imdb/p3Var.pl?Function=DECI&Id=1323415) and publishes separate categories for groups such as Chinese, Filipino, Arab and West Asian. U.S. census questions differ. The map cannot recover how a person would have answered the Canadian questionnaire.

## Reading the chart

The denominator is the area's entire population for that period. Each resident contributes to one displayed category. The chart uses Hispanic origin first, then the remaining single-race counts. The U.S. tables above it keep their original definitions.

| Displayed group | How the map estimates it |
| --- | --- |
| East Asian | Chinese, Taiwanese, Japanese, Korean, other East Asian responses and Vietnamese, with Hmong excluded |
| South Asian | Includes Asian Indian, Bangladeshi, Nepalese, Pakistani, Sri Lankan and other available South Asian groups |
| Southeast Asian | Includes Filipino, Cambodian, Hmong, Laotian, Thai and other Southeast Asian responses, with Vietnamese excluded |
| European / White | Non-Hispanic White alone after deducting the Middle Eastern estimate. This can include people without reported European ancestry. |
| African / Black | Non-Hispanic Black or African American alone |
| Middle Eastern | Middle Eastern or North African (MENA) alone, or a related ancestry estimate. This includes North Africa and does not cover all groups classified as West Asian in Canada. |
| Indigenous | Non-Hispanic American Indian or Alaska Native alone. This does not measure Canadian Indigenous identity or tribal enrollment. |
| Latin American | Hispanic or Latino of any race. This includes some Spanish origins and misses some Latin Americans, including many Brazilians. |
| Other or multiple groups | Remaining people, including non-Hispanic multiracial, Pacific Islander, other race and unassigned Asian responses |

The detailed Asian tables include people of all Hispanic origins. The map applies their subgroup proportions to non-Hispanic Asian alone, assuming the same proportions within that subset. Central Asian, unspecified and unresolved responses can remain in the last row. The map estimates MENA within the non-Hispanic White count, capped at that count. Household reporting, race, ancestry and origin do not correspond exactly. Single-ancestry counts in particular can miss people who report several origins.

Counts use whole residents. Percentages use largest-remainder rounding to tenths, so the displayed shares total 100%. A rounded 0.0% can represent a small positive count. Geography, category changes, sampling error and disclosure protections limit comparisons across years.

## Sources and calculations

- **2020.** The [Census DHC P5 table](https://api.census.gov/data/2020/dec/dhc/groups/P5.html) provides the Hispanic origin and race totals. The [Detailed DHC-A](https://www.census.gov/data/tables/2023/dec/2020-census-detailed-dhc-a.html) T01001 counts use [iterations](https://www2.census.gov/programs-surveys/decennial/2020/technical-documentation/complete-tech-docs/detailed-demographic-and-housing-characteristics-file-a/2020-census-hispanic-origin-and-race-iterations-list.xlsx) 3764, 3781 and 3793 for the three Asian regions, 3766 for Hmong, 3804 for Vietnamese and 1071 for MENA. Only “alone” counts enter these calculations. Hmong moves from East to Southeast Asian and Vietnamese moves in the reverse direction before scaling.
- **Missing 2020 detail.** The Bureau adds statistical noise and [uses different publication thresholds](https://www2.census.gov/programs-surveys/decennial/2020/data/detailed-dhc-a/detailed-dhc-a-summary-file-technical-document.pdf) for substate regional and detailed groups. Missing counts are unknown. Published subgroups provide a starting point for missing region totals. Remaining Asian counts use local 2010 proportions when available, then a broader geographic mix or intersecting tracts. Unpublished values are limited using the release thresholds. Where noisy subgroup counts exceed the broad Asian total, the chart scales them down proportionally. For unpublished MENA counts, the map first subtracts published counts and available origin detail from the parent total, then distributes the balance among remaining counties or tracts by non-Hispanic White population. Inconsistent noisy totals and caps can leave a residual. Small-area estimates are especially uncertain.
- **2000 and 2010.** Summary File 1 provides Hispanic origin by race and Asian subgroups in [2000 PCT5](https://api.census.gov/data/2000/dec/sf1/groups/PCT005.html) and [2010 PCT5](https://api.census.gov/data/2010/dec/sf1/groups/PCT5.html). The 2000 MENA proxy uses Arab, Assyrian/Chaldean/Syriac, Iranian and Israeli first responses from [SF3 PCT16](https://api.census.gov/data/2000/dec/sf3/groups/PCT016.html), normalized to the sample population. The 2010 MENA estimate interpolates the share within non-Hispanic White between the 2000 and 2020 proxies. Missing endpoint detail uses a broader area. Boundary changes and differences between ancestry and race responses make this an approximation.
- **2024 five-year ACS.** The [2020–2024 ACS B03002](https://api.census.gov/data/2024/acs/acs5/groups/B03002.html) supplies race by Hispanic origin. [B02015](https://api.census.gov/data/2024/acs/acs5/groups/B02015.html) supplies Asian detail. [B04004](https://api.census.gov/data/2024/acs/acs5/groups/B04004.html) supplies single ancestry responses for the same four MENA proxies used in 2000. The Arab subtotal already includes national origins such as Lebanese and Egyptian. Those rows are never added again. ACS figures appear only when the ACS option is selected.
- **1970–1990.** Where the archive supplies compatible broad categories, the chart approximates shares using local 2000 proportions within each race and the historical Hispanic total. It separates the combined Asian and Pacific Islander count using the local 2000 ratio. Sparse records and earlier censuses show a coverage note. The chart omits counts for these approximations.
- **2030–2100.** The [existing model](census-race-projections.md) supplies projected race and ethnicity percentages. The chart applies the 2020 non-Hispanic proportions within race, constrained to fit those projected totals, then uses the area's 2020 subgroup split. It holds subgroup proportions fixed. These scenarios use no ACS estimates and do not forecast separate migration rates for the subgroups.

## Geographic coverage

The map prefers the selected boundary’s own counts. For 2020 geographies without detailed regional tables, it combines tract proportions using the non-Hispanic Asian and White counts of blocks in each intersection. Block groups use their parent tract. Place+ uses the same block-to-neighborhood assignments as the profile and weights subgroup shares by the appropriate populations in each tract. Neighborhood ACS estimates use the profile’s 2020 block-group population weights. Merged urban areas add the component ACS counts before computing shares. A boundary without appropriate local detail may use a broader area. Zero-population records have no percentages.

## Rebuilding

After building census history, race combinations, profiles and Place+, run `npm run population-group-data`. The Python builder uses the same geographic helpers and dependencies as Place+. It checks population, Hispanic origin and non-Hispanic White counts against the archived profiles and publishes compressed files in `data/population-groups`. For a fresh import after changing upstream archives or neighborhood definitions, start with an empty `reports/census-history-cache/population-groups` cache. Run `npm run test:map` to check the data and chart.
