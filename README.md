# Where California's rivers come from

An interactive map and a 13-second vertical film of every NHDPlus V2.1 stream in California (150,953 reaches, 290,308 km), colored by where the water originates. Tap a river to light up everything upstream and see its origin mix, controlling dam and destination.

**By length:** 22% Mojave & Sonoran Deserts, 22% Coast Range, 16% Sierra Nevada, 11% Southern California, 9% Klamath Mountains, 6% Sierra foothills, 6% Cascades & Modoc, 5% Central Valley, 3% Great Basin.

These are shares of stream *length*, not water volume. Many desert washes are dry most of the year.

## Moving water

The page opens with the rivers growing from their sources to the sea in about 6 seconds, in order of distance from the source. After that, pulses of light run downstream on every stream, in the stream's own color.

- Any tap, click, scroll or key skips the intro. `?tour=1` goes straight to the tour, without the intro.
- The pause button above **3D** stops and restarts the flow. On phones it is hidden during the tour.
- Larger rivers have longer, faster pulses. The speed shows direction and size; it is not measured water speed.
- Canals and aqueducts stay still, as dashed lines. They are built channels, and the data does not reliably say which way they run.
- With "reduce motion" switched on in the system, the map is still and has no intro. The play button starts the flow.
- The steady flow is limited to 30 frames per second, stops when the tab is hidden, and draws fewer small streams if the device is slow.
- Code: `src/flow.ts`, `src/flow-worker.ts`. Method and frame times: [BUILD_REPORT.md](BUILD_REPORT.md).

## Guided tour

**Tour** plays ten stops and a statewide ending: Shasta Lake, Feather, American, the Delta, Tuolumne, Kern, Owens and the LA Aqueduct, California Aqueduct, Colorado and the All-American Canal, Russian River.

- Keys: left and right arrows change the stop, space pauses and plays, Escape exits. Dragging or zooming the map pauses.
- Links: `?tour=1` starts at stop 1, `?tour=1&stop=3` at stop 3. Any other stop value starts at stop 1.
- Stops are NHDPlus COMIDs in `TOUR` in `pipeline/common.py`. `validate.py` checks each one's river name and controlling dam; `export.py` writes them to `meta.json` with exact origin shares and an outline for the camera. Wording and camera angles are in `src/tour.ts`; every percentage, dam, destination and length in a caption is filled in from the data.
- Shares are of upstream drainage area, not water volume. Lengths count streams inside California only.
- Canals are never part of a trace. Stops 7 to 9 light an aqueduct as a dashed white line, and the caption says so.

## 3D terrain

The page opens as a flat statewide map. The **3D** button, or tilting the map, switches the terrain on; levelling the map switches it off.

- Desktop: right-drag or Ctrl-drag tilts and turns. Phone: two fingers. The compass, or the 3D button again, goes back to flat.
- From the statewide view the button flies to the Sierra, seen from the Central Valley, because at state scale the mountains are only a few pixels high.
- Heights are exaggerated 2 times on desktop and 1.8 times on phones. Phones also use a coarser elevation grid.
- The tour runs in 3D. Its **3D** button switches it to a flat, north-up version.
- If the elevation tiles do not load, the map stays in 2D, says so, and the button tries again.
- Elevation comes from Terrain Tiles on AWS (no key), requested only in 3D: about 8 MB for the first Sierra view on desktop and 3 MB on a phone, 39 MB and 16 MB after the whole tour. All code is in `src/terrain.ts`; tour cameras are in `src/tour.ts`.

## Run

```bash
npm install
npm run dev        # development
npm run build      # type check and production build in dist/
npm run verify     # Playwright checks: map, flow, tour, terrain, overlap, credits, frame times (about 3.5 minutes)
VERIFY_URL=https://example.vercel.app npm run verify   # same checks on a deployed site, no local server
node scripts/record-tour.mjs tmp/tour.mp4 2.4   # 1080x1920 video of the tour at 2.4x speed, needs ffmpeg
node scripts/record-flow.mjs tmp/flow          # intro, steady flow and 3D at real speed, phone and desktop video
```

The processed data is in `public/data/`, so the app runs without the pipeline. The flat map makes no requests to other hosts; 3D loads elevation tiles from `s3.amazonaws.com`.

In PowerShell, set the address first: `$env:VERIFY_URL = 'https://example.vercel.app'; npm run verify`.

`vercel.json` runs only the Vite build. The map needs byte-range (206), uncompressed responses for `ca-rivers.pmtiles`; `npm run verify` checks this.

## Upgrade MapLibre with care

In 3D, `src/flow.ts` reads MapLibre's own terrain mesh and elevation textures, which are not public API. Run `npm run verify` and look at a 3D view after any `maplibre-gl` upgrade.

## Rebuild the data

```bash
uv venv --python 3.13 .venv
uv pip install --python .venv/Scripts/python.exe -r requirements.txt
.venv/Scripts/python pipeline/run_all.py               # downloads 373 MB on the first run
.venv/Scripts/python pipeline/film.py tmp/film.mp4     # needs ffmpeg
```

Tiling needs tippecanoe 2.79 in WSL Ubuntu (no root needed). Install micromamba in `~/ca-rivers-tools`, then:

```bash
./micromamba create -y -r ~/ca-rivers-tools/mm -n tip -c conda-forge tippecanoe
```

## Source regions

| Source region | EPA Level III codes and names |
|---|---|
| Sierra Nevada | 5 Sierra Nevada |
| Sierra foothills | 6 Central California Foothills and Coastal Mountains, east of the Central Valley |
| Cascades & Modoc | 4 Cascades; 9 Eastern Cascades Slopes and Foothills |
| Klamath Mountains | 78 Klamath Mountains/California High North Coast Range |
| Coast Range | 1 Coast Range; 6 Central California Foothills and Coastal Mountains, west of the Central Valley |
| Southern California | 8 Southern California Mountains; 85 Southern California/Northern Baja Coast |
| Central Valley | 7 Central California Valley |
| Mojave & Sonoran Deserts | 14 Mojave Basin and Range; 81 Sonoran Basin and Range |
| Great Basin | 13 Central Basin and Range; 80 Northern Basin and Range; any other code inside VPU 16 |
| Upper Colorado (out of state) | every other code inside VPU 14 and 15 (Rockies, Colorado Plateaus, Wyoming Basin, Arizona) |

### How ecoregion 6 is split

EPA puts the Sierra foothills and the coastal mountains in one Level III region, 6. Its mainland part is a single ring around the Central Valley (7), so it cannot be sorted polygon by polygon. `read_ecoregions()` in `pipeline/common.py` cuts it in EPSG:5070:

1. Slice the valley every 2 km and join the midpoints of the longest piece of each slice. This gives a centre line that follows the valley's tilt and bend, and ignores side arms.
2. Extend the line past both ends, along the trend of the nearest 100 km of valley.
3. Region 6 east of the line is "Sierra foothills" (19,818 km²). West of it is "Coast Range" (56,861 km²), including the San Francisco Bay islands.

The line crosses region 6 only twice: for 63 km near the Sacramento River between Red Bluff and Redding, and for 1.2 km at Grapevine, between the San Emigdio Mountains and the Tehachapi foothills.

Limit: north of Oroville the foothills lie below the Cascades, not the Sierra. They hold 2,929 km (16%) of the "Sierra foothills" streams. EPA Level IV would separate them; it was not in the cached data.

## Method in short

- **Origin**: local drainage area is assigned to a region and pushed downstream. Side channels get 1% of the flow each, so area is conserved. A dominant share below 65% counts as mixed.
- **Dams**: NID dams at least 50 ft high with at least 1,000 acre-ft, or any dam with at least 10,000 acre-ft. A reach is regulated when such dams control at least 50% of its drainage area.
- **Canals**: drawn separately; natural water is not routed through them. Exception: 156 drawn reaches coded as canal or pipe but carrying a GNIS river name (such as the lower Santa Ana River) are treated as rivers.

Details, counts and limits are in [BUILD_REPORT.md](BUILD_REPORT.md).

## Credits

USGS/EPA NHDPlus V2.1, USACE National Inventory of Dams, EPA Level III Ecoregions, US Census TIGER/Line, Mapzen Terrain Tiles on AWS (hillshade and 3D terrain): 3DEP, SRTM and GMTED2010 data courtesy of the U.S. Geological Survey, ETOPO1 from NOAA, INEGI Continental relief 2016 for Mexico. Visual style after Milan Janosov's "Which ocean?".
