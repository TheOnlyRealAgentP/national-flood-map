# National Flood Map -- build plan

A public, read-only web map of the return-period flood extents produced by the
FIMserv project (`D:\FIMserv_Project`). People look at the maps; nothing is
computed for them. Export is limited to prebuilt files and a picture of the view.

Written 2026-11-13. Decisions from the owner the same day:

| Decision | Choice |
|---|---|
| Where the site lives | new repo `national-flood-map` in the owner's personal GitHub, served by GitHub Pages |
| Where the big tiles live | a public Hugging Face dataset (free, CDN, range requests + CORS) |
| 500-year | shown where it exists (171 LP-III HUC8s), labeled as partial coverage |
| GitHub access | GitHub CLI installed with winget; owner runs `gh auth login` once |
| Purpose | public viewer; export of prebuilt files and the current view only |
| Metadata | everything we have, per HUC8 and per reach, minus anything private |

## What exists (measured 2026-11-13)

- 2,145 finished HUC8s: 1,974 CIROH (2, 5, 10, 25, 50, 100 yr), 171 LP-III (+500 yr);
  one HUC8 (16020201) also has 1000 yr. 0 partial. Of 2,326 US HUC8s, the 181 not
  mapped have no NOAA HAND (145 Alaska, 25 Pacific, 11 open water / bays).
- `webapp/tile_cache/flood/<huc8>.tif`: one web COG per HUC8, EPSG:3857 at 9.554 m
  (= web zoom 14), aligned to the tile grid (`targetAlignedPixels`), OR-pooled
  overviews. Pixel = which periods flood it: 1,670 "rank" encoded (all with 0
  nesting breaks, so lossless), 475 "bits" encoded. `index.json` holds periods,
  wet km2 per period and bounds for every one. 4.0 GB total.
- Per-reach discharge: `USA/<State>/<huc>_<Name>/discharge/RP<t>YR_<huc>.csv`
  (feature_id, discharge m3/s).
- Reach geometry + attributes (order, length, slope, USGS gage, channel shape):
  `~/Box/FIMserv_Terrain/<basin>/flood_<huc>/<huc>/nwm_subset_streams.gpkg`
  (Box Drive, read on demand). No stream names in NWM.
- Names: in CONUS the NWM feature_id is the NHDPlusV2 COMID, so GNIS names join
  from NHDPlusV2. Alaska / Hawaii / PR / Pacific reaches stay unnamed (searchable by ID).
- Catchments: `USA/<State>/<huc>_<Name>/raw/nwm_catchments_proj_subset.gpkg`.
- Job records: `webapp/jobs_store.json` (mode, periods, start/finish times).

## Invariants

1. **The FIMserv project, its conda env and Box are read-only.** Build scripts read
   from them and write only under `D:\national-flood-map\`. The one exception is a
   dated entry appended to `D:\FIMserv_Project\HISTORY.md` at the end.
2. **Nothing private is published**: no hostnames, user names, e-mail, local paths,
   log text or job IDs. A privacy check scans every file before upload.
3. Separate build env `nfm-build` (conda-forge). The `fimserve` env and its
   numpy pin are never touched.
4. Merges at HUC8 seams are bitwise OR (same rule as FIMserv hard rule 14).
5. Code MIT-licensed. Data CC BY 4.0 (owner may change). The site states it is a
   research product, not a FEMA regulatory map.
6. Big files (> 50 MB) go to Hugging Face only. The GitHub repo stays under 200 MB.

## Architecture

```
GitHub Pages (repo national-flood-map)          Hugging Face dataset (national-flood-map-data)
  index.html, app.js, style.css (no build)        flood.pmtiles      raster, z0-14, 8-bit PNG bitmask
  data/huc8.pmtiles   HUC8 polygons + status     streams.pmtiles    NWM reaches + attributes, z3-14
  data/catalog.json   per-HUC8 metadata          cogs/<huc8>.tif    per-HUC8 bitmask COG (download)
  data/stats.json     national/state/HUC2/order  reaches/<huc8>.csv per-reach table (download)
  data/search/*.json  stream-name index shards   metadata.json      dataset metadata + dictionary
  data/metadata.json  dataset metadata
```

- **Map**: MapLibre GL JS 5 (globe and flat projection toggle, same layers on both).
- **Basemap**: OpenFreeMap vector tiles (free, no key, OSM) under our own style,
  written for this map: muted land, blue hydrography, labels drawn above the flood
  layer. Alternates: USGS National Map imagery and shaded relief (public domain).
  A self-hosted OSM basemap was considered and rejected: a US extract is tens of GB
  to host and would not draw better than a custom style on OpenFreeMap.
- **Flood layer**: one raster PMTiles. Each pixel is a global 8-bit mask
  (bit 0 = 2 yr, 1 = 5, 2 = 10, 3 = 25, 4 = 50, 5 = 100, 6 = 500, 7 = 1000).
  A MapLibre custom protocol decodes each tile and colors it in the browser, so one
  tile set serves every view: a single period, or all periods stacked (each pixel
  colored by the most frequent period that floods it). Overviews are OR-pooled, so
  thin rivers stay continuous when zoomed out.
- **Streams**: vector PMTiles written by GDAL's PMTiles/MVT driver (in `nfm-build`;
  tippecanoe would need system packages in WSL, which we don't install). Reaches
  are split into stream-order bands, each its own layer with its own minimum zoom,
  so small streams appear only when zoomed in. Click a reach: name, ID, order, length, slope,
  gage, discharge per period, flooded area per period, HUC8.

## Site features

- Legend with per-period color swatches and toggles; single / stacked mode; opacity.
- Globe / flat toggle; basemap switcher; light/dark aware.
- HUC8 selector: type a code, name or state, or click the map. Panel: metadata,
  method, periods, flooded km2 per period (chart), reach count, stream km, gages,
  downloads.
- Stream search: name or feature ID, client-side index, fly to the river.
- Stats view: national totals, by state, by HUC2 region, by stream order, coverage
  map (mapped / no NOAA HAND / not run).
- Export: PNG of the current view with legend and attribution; per-HUC8 downloads
  (COG, reach CSV, metadata JSON); stats tables as CSV.
- About page: methods (HAND, NWM retrospective, LP-III vs CIROH, why 500 yr is
  partial), data dictionary, coverage gaps, disclaimer, citation, licenses, credits.
- Works at phone width.

## Phases and checks

0. **Setup.** Repo, LICENSE, `nfm-build` env, GitHub CLI. Owner: `gh auth login`,
   Hugging Face account + write token (`hf auth login`).
1. **Hosting spike (gate).** Upload a small test PMTiles to the HF dataset and load
   it in MapLibre from localhost. Pass = tiles draw and range requests return 206
   through HF's redirect. Fail -> stop and bring options back to the owner.
2. **Flood tiles.** `build/flood_tiles.py`: z14 tiles from every COG (LUT to global
   bits, OR at seams) into a scratch SQLite store, OR-pooled pyramid to z0,
   PNG-encode, write `flood.pmtiles`.
   Checks: per-HUC8 wet pixel count at z14 equals the COG's own count for 25
   random HUC8s; a seam tile matches the OR of its neighbors; z0-z14 visual pass.
3. **Streams.** `build/reaches.py`: reach table (Box geometry + discharge + names +
   flooded area per catchment from the COGs) -> GeoParquet -> GDAL PMTiles ->
   `streams.pmtiles`; per-HUC8 CSVs; search shards.
   Checks: reach count per HUC8 equals the discharge CSV row count; names joined
   for most CONUS reaches; 10 hand-checked reaches.
4. **Metadata and stats.** `build/catalog.py`: catalog.json, stats.json,
   metadata.json, huc8.pmtiles. Checks: totals equal `project_status.py`
   (2,145 / 1,974 / 171); privacy scan clean.
5. **Site.** Frontend per the feature list. Checks: Playwright run against a local
   server (globe/flat, every period, HUC8 select, stream search, export, phone width).
6. **Publish.** Upload data to HF, push to GitHub, enable Pages, rerun the Playwright
   checks against the live URL.
7. **Docs.** README, dated HISTORY.md entry in FIMserv, memory note.

## Progress log

- 2026-11-13: plan written; repo created at `D:\national-flood-map`.
- 2026-11-13: `nfm-build` env created (python 3.12, GDAL 3.13.3 with the PMTiles driver);
  GitHub CLI 2.104 installed with winget. Installing tippecanoe's build deps with sudo in WSL
  was refused by the permission system, so stream tiles use GDAL's MVT writer instead.
- 2026-11-13: **flood.pmtiles built**: 1,601,064 z14 tiles (55,738 HUC8-seam merges) in 4.5 min,
  pyramid to z0 (2,259,182 tiles total), PNG pack 5.00 GB. Verify: 25/25 random HUC8s lost
  no bits at seams; Mercator-corrected wet area matches the COG index (16020101: 23.2 km2).
- 2026-11-13: **finding: 36 "complete" HUC8s are dry.** All 19 Alaska, 8 Hawaii, 7 PR/USVI and
  2 Pacific HUC8s logged "CIROH covered 0/N reaches" and wrote empty discharge CSVs, then
  all-dry rasters, which count as complete on disk. Real flood coverage = 2,109 HUC8s, all in
  the lower 48. Logged in FIMserv BUGS.md as `ciroh-zero-coverage-counted-complete` (open).
  The site shows them as "Run, no discharge".
- 2026-11-13: 71 HUC8s' terrain is still a zip in Box (the 11-08 `--unzip-existing` hit
  transient Box Drive "not a zip file" reads). One reopened fine (123 members = files.json);
  reaches.py reads `nwm_subset_streams.gpkg` out of the zip without touching it.
- 2026-11-13: stream names: NHDPlusV2 VAA parquet from HydroShare resource
  6092c8a62fac45be97a09bfd0b0bf726 (2,691,339 COMIDs, MD5 matches HydroShare's checksum).
- 2026-11-13: **palette**: dataviz `validateOrdinal` on the basemap land colors. No 7-step
  (or 6-step, on light) single-hue blue ramp reaches the 0.06 adjacent-lightness gap; blue
  steps are 0.047 apart. Chose the best passing-contrast steps (light 300-700, dark 100-600,
  every step >= 2:1 vs the land color) and added a second channel: click any flooded spot for
  its exact periods; per-period toggles and single-period mode stay available.
- 2026-11-13: owner: personal GitHub (TheOnlyRealAgentP, edu account) and the same HF account. Hosting
  spike passed (302 -> us.aws.cdn.hf.co, 206 with ACAO on both hops, Content-Range exposed).
  `huggingface_hub` 2.4 dropped `upload_large_folder`; publish_hf.py uses `upload_folder` with globs.
- 2026-11-14: UI pass after a look at flood viewers and map-UI guidance (slider beats drop-down for
  flood hazard maps, MDPI 2026; plain-language period meanings; bottom sheets on phones): period
  slider + play, period descriptions, Photon place search, hillshade + optional 3D terrain (AWS
  Terrain Tiles), collapsible panel with mini legend, loading bar, share link, intro card, 40 px
  touch targets. Zoomed out (< z6.5) the OR-pooled raster read as a solid sheet, so watersheds are
  shaded by % of area in the 100-yr floodplain (breaks 1/2.5/5/10/20%, median 4.1%) and the raster
  fades in from z5.5 to z7. `idle` never fires while a source fails, so loading/export/ID search
  wait on rendered tiles with a timeout instead.
- 2026-11-14: reaches 2,109/2,109 HUC8s (2,150,677 unique reaches, 99.7% NHDPlusV2 match, 42.7% named);
  10230006's organized raw/ files are 0 bytes -> fall back to Box; zips that read as "not a zip" are
  read through once to make Box download them, then retried. Catalog: 2,109 mapped, 36 dry, 10 not
  run, 244 no HAND. Two coastal HUC8s model no flooding (no GeoTIFF offered for them).
- 2026-11-14: published: flood.pmtiles, cogs/ (2,107, 4.09 GB), reaches/ (2,109 CSVs), search/ ID shards
  (42 MB, moved off Pages), metadata.json, dataset card on HF; site commits 09bd11b, fa17fc0, cbd3521.
  Live UI check 12/15 (the 3 failures are the stream tiles, still building).
- 2026-11-14: **launched.** streams.pmtiles (1.49 GB, z3-12, 183,558 tiles, GDAL MVT in 66 min) uploaded.
  HF dataset: flood.pmtiles, streams.pmtiles, 2,107 GeoTIFFs, 2,109 reach CSVs, 256 ID shards,
  metadata.json, README (test file removed). Live `tests/ui_check.py` 15/15; extra live checks: feature-ID
  search -> Ogden River 10275840, About coverage/citation/dictionary, GeoTIFF + CSV downloads 206 with CORS.

## Engineering tool (branch `engineering-tool`)

### Decisions

| Question | Choice |
|---|---|
| Order of what a section shows | flooded widths, FEMA's level, our estimate |
| When an estimate is given | banks within 2 ft, at most 10% of the wet ground more than half a foot above them, no pit |
| Larger flood lower than a smaller one | under half a foot: "about the same as"; more: both withdrawn |
| Pits | wet ground 1 m below the river, or a 2-year flood that would be deeper than 8 m (order 1-4), 13 m (5-7), 25 m (8 and up). Two-year stages in the five watersheds below: 99 of 100 reaches of order 1-3 under 3.2 m, of orders 5 and 6 under 12.7 m |
| Coordinates in files | NAD83 state plane in the state's own foot; UTM in US survey feet where there is no zone |
| River bed, bank stations, n values, reach lengths | never filled in; the read-me lists them as missing |

### Level check (2026-12-31)

Question: how high does the map's water stand, and is it right? 80 of FEMA's cross sections (NAVD88, picked at random, crossing a
HAND stream line) in each of five watersheds. The lines were lengthened until they left the 100-year flood. Ground: 3DEP at 1 m.

*Recovering the level.* NOAA's HAND files (release 4.9.9.0) hold, for each piece of stream, a table of stage against flow, and
HAND in millimeters. Stage for our flow, minus HAND, gives back the published 100-year area (overlap 0.996 to 1.000), once water
shallower than 0.1 ft is dropped as NOAA's program does. Level = ground - HAND + stage.

*Tables only.* At the edge of a flood HAND equals the stage, so ground at the edge minus stage is the bed the model
measures from. Six floods and two banks give up to twelve readings; their middle value plus the stage is the level. It needs
one stage per reach and flood, and no rasters.

| 100-year level, ft | Sections | Median | Typical miss | 1 in 10 over |
|---|---|---|---|---|
| Recovered - FEMA, all | 400 | -1.5 | 2.7 | 11.4 |
| ... Lower Weber UT | 80 | +0.9 | 2.4 | 6.8 |
| ... Upper French Broad NC | 80 | -1.3 | 1.9 | 7.0 |
| ... Middle Neuse NC | 80 | -1.7 | 1.9 | 4.1 |
| ... Elm Fork Trinity TX | 80 | -0.9 | 2.9 | 7.2 |
| ... Upper Red ND/MN | 80 | -10.4 | 10.4 | 21.2 |
| Edge estimate - FEMA (43% of sections) | 172 | -1.8 | 2.7 | 12.4 |
| Edge estimate - recovered | 172 | -0.1 | 0.5 | 3.0 |
| Tables only - recovered (98% of sections) | 394 | -0.1 | 0.6 | 2.6 |
| Tables only - FEMA | 394 | -1.3 | 2.8 | 11.4 |

The levels are as good as the flows. At Fargo USGS gives 38,200 ft3/s for 100 years (121 years of record); the map uses 14,168.

*Scatter limit.* The middle half of the bed readings must lie within 4 ft. Set on these five watersheds: up to there the level stays typically
within about 1 ft of the recovered one.

### National levels (2026-12-31)

`build/stages.py download` and `run`: 2,109 tables, 4.8 GB, sizes and checksums as listed by the bucket; all watersheds done in 16 minutes with two
workers, none failed. 2,122,896 of 2,153,409 reaches (98.6%) have a stage. Without: 24,217 flows beyond the end of NOAA's table, 5,729 lakes, 460 no
flow (all in Utah Lake, 16020201), 107 not in the table. 4,758 single floods are left out because they would come out lower than a smaller flood, most of
them 500-year flows from another method. Result: `data/stages/`, 34.5 MB in 2,109 files, about 3 KB packed for each watershed a visitor opens.

*Test.* Three watersheds in each state, at random (seed 20261231), with at least 30 FEMA sections in their box, written down at 14:38 before the national
run; the five pilot watersheds left out. Up to 10 sections in each, at random. 116 of 143 watersheds had sections that cross a stream of the map; 27 had
none. The rules were not changed afterwards. One bug was found through the worst cases and fixed: FEMA's length unit "Miles" was read as meters (4 sections).

| Map - FEMA, 100-year level, ft | Sections | With a level | Median | Typical miss | 90% between |
|---|---|---|---|---|---|
| All | 1,131 | 780 (69%) | -1.0 | 2.1 | -7.6 and +5.1 |
| Small streams, order 1-2 | 562 | 423 | -1.1 | 1.7 | -6.5 and +2.9 |
| Order 3-4 | 342 | 245 | -0.8 | 2.3 | -6.9 and +6.1 |
| Rivers, order 5 and up | 227 | 112 | -1.1 | 4.0 | -14.3 and +11.0 |

No level: edges contradict each other 252, the map shows no flood 79, too few edges 11, no flood at the stream 7, flow beyond the table 2.
Rhode Island has no watershed in the test. All sections: `data/levels-check.json`.

### Flows against gauges (2026-12-31)

`build/gauges.py`: 7,418 gauges on the map's streams, 4,230 with USGS peak-flow statistics, 4,107 compared. 100-year flow: median ratio 0.92, 70% within a
factor of 2, 21% under half, 9% over double. Weakest: North Dakota (80% of 71 under half), New Mexico, Texas. 91,703 reaches (4.3%) can be checked by a
gauge on the same river; 19,926 of them are under half, 4,842 over double.

### Found in the published data

- Hybrid watersheds: the 500-year flow is below the 100-year flow at 5,212 of 57,823 reaches (102 watersheds).
- 24,217 reaches whose 100-year flow is beyond NOAA's table: 57% show no flood at all, against 10% of their neighbors.

### Correcting the two problems (planned, not started; measured again 2027-01-01)

*500-year flow below the 100-year flow.* 126 "Hybrid" watersheds, 109 of them in Texas, take 2 to 100 years from CIROH's flows and only
500 years from our own LP-III fit to the NWM v3.0 retrospective. The gauges say which of the two is wrong (map / gauge, middle value):

| | 2 | 5 | 10 | 25 | 50 | 100 | 500 years |
|---|---|---|---|---|---|---|---|
| Hybrid, 242 gauges (500 years: 234) | 0.53 | 0.64 | 0.62 | 0.59 | 0.53 | 0.48 | 1.05 |
| LP-III watersheds, 28 | 1.07 | 1.13 | 1.08 | 0.96 | 0.98 | 0.94 | 0.85 |
| CIROH watersheds, about 3,800 | 0.94 | 1.03 | 1.03 | 1.01 | 0.98 | 0.94 | |

So the 2- to 100-year flows are about half of what they should be, and the 500-year flow is right in the middle. But only in the middle:
by river region (`data/flow-regions.json`) the 500-year value runs from 0.32 (Lower Cimarron) over 1.25 (Lower Colorado) to 8.69 (Galveston Bay-San Jacinto,
19 gauges), and on 18,667 of the 57,823 reaches (32%) it is more than 5 times the 100-year flow, on 1,328 more than 100 times. At the 285 Texas gauges
with both flows it is at most 3.7 times. In the 45 watersheds that take all periods from the fit this hardly happens (187 of 30,176 reaches, middle 1.38).
CIROH's flows are low in the other Texas watersheds too (51 gauges, 0.34). An earlier version of this plan scaled the 500-year flow from CIROH's 100-year
flow. Continuing CIROH's curve to 500 years gives 0.36 to 0.40 of the gauges instead of 1.05, so that is dropped.
1. Get the fit's 2- to 100-year values for these watersheds, and its skew on each reach.
2. See how the fit behaves on reaches that are dry in most years: a free skew from 44 peaks can run away. Bulletin 17C (England et al., 2018,
   https://doi.org/10.3133/tm4B5) weights it with a regional skew and sets low peaks apart. Without such a limit the fit must not be used there.
3. Test on the 242 gauges, by river region, before anything is mapped. Take the fit only in regions where it is clearly better, not everywhere.
4. Look at the other CIROH watersheds in Texas in the same way.
5. Map the watersheds again, then tiles, reach tables, stages and the accuracy page.

*Floods missing beyond the end of NOAA's table.* 24,217 reaches in 581 watersheds; 50 watersheds hold 81% of them, most on the flat land along the lower
Mississippi (Big Sunflower: 80% of its reaches). In the eight worst, 93% of these reaches are of order 1 or 2, against 40% of the others. The slope in our
reach table does not tell them apart (at most 0.00001 at 35% of both), and their flow for their area is not larger. The cause is not known yet.
1. Look at the slope, roughness and cross section in NOAA's own table files for three of these watersheds, chosen beforehand.
2. Do not extend a table by its last two points: the stage would be a guess of tens of feet.
3. If NOAA's slope is the cause, a corrected table is a new model result and must be marked as ours. Test it against FEMA's sections in ten such
   watersheds, chosen before looking, before anything is mapped again. If it does not pass, the warning stays.

Until then the page warns at each such reach and gives no level.

### Downloads (2027-01-01)

- Areas: the visible part of the map, a drawn outline, a watershed. Limit 400 tiles at zoom 14.
- Largest watershed by flooded area tried (08080202, 1,659 km2 in the 100-year flood): 8 s, 6.4 MB as GeoPackage in the ZIP.
- Checked: cells against the published GeoTIFF (watersheds the same, drawn areas within 0.3%), shapes valid,
  all four formats in the same place, all 106 state plane zones within 0.001 ft of PROJ.
- Not done: stream lines as a second layer, a GeoTIFF cut to the drawn area.

### Known

- MapLibre 5.6.0 sometimes loses one frame on a long flight in globe view (`_updateRetainedTiles`, "reading 'key'"). The map arrives as it should.
  The site had this before the engineering tool. The function is rewritten in 5.24; update the library in a step of its own, with all tests.
