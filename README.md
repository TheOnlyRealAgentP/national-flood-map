<picture><source media="(prefers-color-scheme: dark)" srcset="icons/icon-dark.svg"><img src="icons/icon.svg" width="72" alt="Logo: a map pin filling with water"></picture>

# National Flood Map

An interactive web map of modeled flood extents for US watersheds: the 2-, 5-, 10-, 25-,
50- and 100-year floods for every mapped HUC8 in the lower 48, and the 500-year flood
where the LP-III method was used. Click any stream for its return-period discharge and
flooded area, open any watershed for its metadata and downloads, or browse national
statistics.

**Live map:** https://nationalfloodmap.com/
**Data (tiles, GeoTIFFs, reach tables):** https://huggingface.co/datasets/TheOnlyRealAgentP/national-flood-map-data

> Research product. Not a FEMA regulatory flood map; not for insurance, permitting,
> property or emergency decisions. Extents only, no depth.

## How it works

- The page is static (GitHub Pages): `index.html`, `style.css`, `app.js`, and small
  JSON / PMTiles files in `data/`. No build step.
- [MapLibre GL JS](https://maplibre.org) 5 draws the map, as a globe or flat.
  The basemap is [OpenFreeMap](https://openfreemap.org) vector tiles under a custom
  style, with USGS imagery and shaded relief as alternatives.
- The flood layer is one national raster [PMTiles](https://protomaps.com/docs/pmtiles)
  file whose pixels hold a bit mask of the return periods that flood them. The browser
  colors each tile for the current legend selection, so one tile set serves every view.
- Stream reaches are a vector PMTiles file with discharge and flooded area for each period.
- The large files are served from a Hugging Face dataset, which supports the HTTP range
  requests PMTiles needs.
- FEMA's flood zones (`fema.js`, off at first) are drawn by FEMA's own map service in this map's colors, from
  zoom 13 on, the scale at which FEMA shows them. A click names the zone. Where FEMA has no digital map, the
  panel says so. Test: `python tests/fema_check.py --out DIR`.

## Cross sections

*Section* in the top bar, then a click on a stream (for a line at right angles) or on two points.
Sections can be named, moved by their ends, turned round, kept, and shared in the link.

| Part | Where | What |
|---|---|---|
| Rules and projections | `core/` (Rust, no dependencies), built to `lib/nfm_core.wasm` | stations, flooded widths, estimated levels, pits, thinning, state plane and UTM |
| Data | `section-data.js` | ground from USGS 3DEP, flood bit masks, FEMA levels from the NFHL, state plane zone |
| Tool | `section.js` | map, panel, profile |
| Flow check | `flows.js` | gauges on the same river, marks on the map |
| How good is it? | `validation.html` | gauges and FEMA levels, by state |
| Files | `section-export.js` | CSV, SVG, PNG, DXF (plan and profile), HEC-RAS package |

What is shown, surest first: the flooded widths; FEMA's 1% level at FEMA's own cross sections nearby;
how the flow compares with a USGS gauge on the same river; our estimate of the level. The estimate is the
model's stage for the flow (NOAA's HAND tables) on a bed read from the edges of all floods. It is withheld
when these contradict each other, in lakes, and when the flow is beyond the end of the table. On a line that
crosses no stream it comes from the two edges of a flood alone, and only when they agree within 2 ft.
Checks against FEMA and USGS gauges: `validation.html`, with the details in `PLAN.md`.

HEC-RAS 7.0.1 has read the `.RASImport.sdf` file (2026-12-31; every point within 0.01 ft). The CSV table
follows the columns in the HEC-RAS User's Manual and has not been tried in the program.

```
cd core && cargo test
cargo build --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/nfm_core.wasm ../lib/
python build/spcs.py cb_2023_us_county_5m.shp     # data/spcs83.json, state plane zones
python build/stages.py download DIR && python build/stages.py run DIR 2    # data/stages/
python build/gauges.py DIR                        # data/gauges.json, flow-check.json, validation.json
python build/flow_regions.py                      # data/flow-regions.json, flows by river region where they come from two sources
python build/odd500.py DIR                        # marks 500-year flows that cannot be right, in data/stages/
python build/levels_check.py CHOSEN SCORED LOG    # data/levels-check.json
python tests/section_check.py --out DIR           # browser, live services
python tests/export_check.py DIR                  # the files, read by ezdxf and PROJ
node tests/lengths_check.js | python tests/lengths_check.py   # distances, areas and stations against PROJ's geodesics
python tests/lengths_ui.py --out DIR              # the stations in every file end at the section's length
python tests/regions_check.py --out DIR           # what is said about flows from two sources
python tests/ras_check.py DIR/ras3/expected.json test.g01   # after an import into HEC-RAS
```

## Site report

*Export*, then *Site report* (or from a section's download menu): one letter page about a cross section, to print or to save as PDF with
the browser. Place, map with FEMA's zones, section, FEMA's level first, flows and levels with the gauge check, limits, sources and how to cite.
`report.js` makes it in the browser; title and note stay there. Test: `python tests/report_check.py --out DIR` (needs poppler).

## Measuring and side by side

Two buttons under the zoom buttons. `measure.js`: click along a line for its length, from three points on also the area, on the
ellipsoid. `compare.js`: a second map on the right of a bar that can be moved, with FEMA's zones alone, one flood alone or the
satellite picture. Test: `python tests/tools_check.py --out DIR` (needs pyproj).

## Flood areas for GIS

*Export*, then *Flood areas for GIS*: the part of the map on screen, an area drawn by hand, or a whole watershed,
for any of the return periods, as GeoPackage, Shapefile, GeoJSON or KML in one ZIP. A table of the streams
(flow, height of the water above the model's bed, flooded area, gauge check) and a read-me with sources, date,
coordinates and limits are always in it. Everything is made in the browser; nothing is uploaded.

| Part | Where | What |
|---|---|---|
| Outlines and file formats | `core/src/trace.rs`, `job.rs`, `files.rs` | follows the cells exactly, not smoothed |
| Work away from the page | `download-worker.js` | reads the map tiles or the watershed's GeoTIFF, cuts the area out |
| Panel | `download.js` | choices, drawing, stream table, read-me |
| ZIP | `zip.js` | shared with the cross sections |

One feature for each flood, with all its separate pieces. Coordinates: longitude and latitude, or state plane in
feet. The outlines carry no elevation; for a level in NAVD88 make a cross section. An area can have at most 400
map tiles, about 30 by 30 miles.

```
python tests/download_ui.py --out DIR             # browser
python tests/download_check.py DIR/*.zip          # GDAL reads the files and counts the published GeoTIFF again
node tests/zones_check.js | python tests/zones_check.py   # all 106 state plane zones against PROJ
```

### Water heights (`data/stages/`)

How high the water stands above the model's river bed, for 2,122,896 of the 2,153,409 reaches and each flood. Source: the stage
tables (`hydrotable.parquet`) of NOAA's Office of Water Prediction HAND release 4.9.9.0, public bucket `ciroh-owp-hand-fim`,
downloaded on 2026-12-31 (4.8 GB), looked up with this map's flows. 2,109 files, one for each watershed, 34.5 MB in all; a visitor
loads only those of the watersheds they open, about 3 KB each. The heights are estimates and as good as the flows behind them.
To make them again: `python build/stages.py download DIR`, then `run DIR 2`, with the reach tables of the dataset in `DIR/reaches/`.
The download took 20 minutes, the run 16. The format is described at the top of `build/stages.py`.

Open a local copy with `?hosted` to use the published tiles instead of `dist/`.

## Rebuilding the data

The `build/` scripts read the outputs of the FIMserv flood-mapping project (paths in
`build/config.py`, overridable with `NFM_FIMSERV` and `NFM_BOX_TERRAIN`) and never write
to them. They need a conda env with GDAL >= 3.8, rasterio, geopandas, pyarrow, pillow,
pmtiles and huggingface_hub.

```
python build/flood_tiles.py base|pyramid|pack|verify   # dist/flood.pmtiles
python build/reaches.py hucs && python build/reaches.py merge
python build/streams.py tiles|search|csv               # dist/streams.pmtiles, data/search/, dist/reaches/
python build/downloads.py                              # dist/cogs/
python build/catalog.py                                # data/catalog.json, stats.json, huc8.pmtiles
python build/metadata.py                               # data/metadata.json, dist/README.md
python build/serve.py                                  # local preview with range requests
```

`PLAN.md` records the design decisions and checks.

## Logo

`icons/icon.svg` (light), `icon-dark.svg`, `favicon.svg` (follows the browser) and `tile.svg` (full square) are the source. Everything else is made from them:
`python build/icons.py` writes the touch icon, the 192 and 512 px icons and `share.png`, the picture shown when a link is shared.

## Credits

NOAA Office of Water Prediction (HAND, National Water Model), CIROH,
[FIMserv](https://github.com/sdmlua/FIMserv), USGS (WBD, NHDPlus V2, The National Map, 3D Elevation Program), FEMA (National Flood Hazard
Layer), US Census Bureau (county boundaries for the state plane zones),
OpenStreetMap contributors and OpenFreeMap.

## License

Code: MIT (`LICENSE`). Data: CC BY 4.0.
