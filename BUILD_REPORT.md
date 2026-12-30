# Build report

Built 2026-12-29, source regions revised the same day (ecoregion 6 split). All counts come from `pipeline/` output.

## Datasets

| Dataset | Version | URL |
|---|---|---|
| NHDPlus VPU 18 NHDSnapshot | NHDPlus V2.1, snapshot 05 | https://dmap-data-commons-ow.s3.amazonaws.com/NHDPlusV21/Data/NHDPlusCA/NHDPlusV21_CA_18_NHDSnapshot_05.7z |
| NHDPlus VPU 18 NHDPlusAttributes | attributes 08 | https://dmap-data-commons-ow.s3.amazonaws.com/NHDPlusV21/Data/NHDPlusCA/NHDPlusV21_CA_18_NHDPlusAttributes_08.7z |
| NHDPlus VPU 16 NHDSnapshot | snapshot 06 | https://dmap-data-commons-ow.s3.amazonaws.com/NHDPlusV21/Data/NHDPlusGB/NHDPlusV21_GB_16_NHDSnapshot_06.7z |
| NHDPlus VPU 16 NHDPlusAttributes | attributes 06 | https://dmap-data-commons-ow.s3.amazonaws.com/NHDPlusV21/Data/NHDPlusGB/NHDPlusV21_GB_16_NHDPlusAttributes_06.7z |
| NHDPlus VPU 15 NHDSnapshot | snapshot 04 | https://dmap-data-commons-ow.s3.amazonaws.com/NHDPlusV21/Data/NHDPlusCO/NHDPlus15/NHDPlusV21_CO_15_NHDSnapshot_04.7z |
| NHDPlus VPU 15 NHDPlusAttributes | attributes 09 | https://dmap-data-commons-ow.s3.amazonaws.com/NHDPlusV21/Data/NHDPlusCO/NHDPlus15/NHDPlusV21_CO_15_NHDPlusAttributes_09.7z |
| NHDPlus VPU 14 NHDSnapshot | snapshot 07 | https://dmap-data-commons-ow.s3.amazonaws.com/NHDPlusV21/Data/NHDPlusCO/NHDPlus14/NHDPlusV21_CO_14_NHDSnapshot_07.7z |
| NHDPlus VPU 14 NHDPlusAttributes | attributes 10 | https://dmap-data-commons-ow.s3.amazonaws.com/NHDPlusV21/Data/NHDPlusCO/NHDPlus14/NHDPlusV21_CO_14_NHDPlusAttributes_10.7z |
| USACE NID, national CSV | "Data Last Updated" 2026-12-28 | https://nid.sec.usace.army.mil/api/nation/csv |
| EPA Level III Ecoregions | file dated 2024-11-14 | https://dmap-prod-oms-edc.s3.us-east-1.amazonaws.com/ORD/Ecoregions/us/us_eco_l3.zip |
| Census state boundary (clip) | TIGER/Line 2024 | https://www2.census.gov/geo/tiger/TIGER2024/STATE/tl_2024_us_state.zip |
| Census shoreline boundary (silhouette) | Cartographic boundary 2024, 1:500k | https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_state_500k.zip |
| Terrain Tiles (static hillshade, tour camera hulls; the app also streams them in 3D, up to z12) | Terrarium z8 | https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png |

Byte sizes and SHA-256 hashes: `data/raw_manifest.json`.

**Why NHDPlus V2.1 and not HR.** V2.1 has one consistent topology across VPUs: with 14, 15, 16 and 18 loaded, every `DnHydroseq` link resolves. It gives 151,000 drawn reaches, which a browser can show all at once. HR is far denser and split into HUC4 packages. VPU 14 was added to the requested three so the Colorado River's origin does not start at Lake Powell.

## Counts

| | StreamRiver | ArtificialPath | Connector | CanalDitch | Pipeline | Coastline |
|---|---|---|---|---|---|---|
| Downloaded VPU 18 | 135,804 | 14,360 | 1,230 | 25,055 | 546 | 1,873 |
| Downloaded VPU 16 | 103,067 | 3,872 | 1,860 | 4,107 | 174 | 0 |
| Downloaded VPU 15 | 100,356 | 5,736 | 1,333 | 2,958 | 63 | 0 |
| Downloaded VPU 14 | 75,967 | 9,336 | 1,466 | 3,301 | 97 | 0 |
| Kept in California | 134,907 | 14,647 | 1,243 | 24,520 | 551 | not drawn |
| Drawn as rivers | 134,907 | 14,647 | 1,243 | 150 | 6 | 0 |
| Drawn as canals | 0 | 0 | 0 | 24,370 | 545 | 0 |

- 492,561 flowlines downloaded, 425,890 with topology, 175,868 kept in California (764 cross the border and were cut).
- 150,953 reaches drawn as rivers, 290,308 km. 24,915 drawn as canals and pipelines.
- 12,159 drawn streams have no NHDPlus topology. They take the region they lie in, the destination of their subbasin, and trace only themselves.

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

**Why region 6 is split.** The first version colored all of region 6 "Coast Range", including the foothills east of the valley. The American River then showed 14% Coast Range water and the statewide share was 27.9%. Region 6 is now cut along the Central Valley's centre line; `README.md` describes the method. EPA Level IV was not cached locally, so the cut uses Level III 7 as the divide.

The change moved 18,329 km (10,863 reaches) from Coast Range to Sierra foothills. One other reach (1.6 km) went from Coast Range to Klamath, because its foothill and coast shares are now counted apart. Routing, dams, regulated reaches and destinations did not change.

## Method choices

**Origin shares.** Each flowline is sampled at five points against the ecoregions; its `AreaSqKm` is split accordingly. 7,628 reaches without a catchment get a token 0.001 km² per km. Areas accumulate from `FromNode` to `ToNode` in `Hydroseq` order. At a divergence each minor path gets 1% and the main path the rest. Area in equals area out (ratio 1.0).

**Drainage area on the card** is this conserved area, not NHDPlus `TotDASqKm`, which repeats the full upstream area on diverted paths (107,116 km² for the San Joaquin River, against 33,527 km² here).

**Canals.** Canals and pipelines receive no natural area. In VPU 18, 1,558 canal reaches in the topology are blocked. Another 175 (323 km) carry a GNIS river name and stay in the network, because they are rivers in built channels: Santa Ana, Whitewater, Pajaro and others. This is a deliberate exception to "all canals in their own layer"; the 156 such reaches in California are drawn as rivers. Streams that end in an unnamed ditch stop contributing there (38,434 km² summed over such endings), so valley-floor totals run low. The Sacramento River shows 49,465 km² at its mouth.

**Dams.** Threshold: height >= 50 ft and storage >= 1,000 acre-ft, or storage >= 10,000 acre-ft. The storage floor keeps tall but tiny dams out. Dams outside California count too (348 snapped), including Hoover, Glen Canyon, Davis and Parker.

| California dams | |
|---|---|
| NID records / unique dams | 1,528 / 1,431 |
| Above the threshold | 365 |
| Snapped / unmatched | 341 / 24 |
| Snap distance median / p90 / max | 96 m / 372 m / 980 m |
| Matched by river name / area within 500 m / nearest / area within 1 km | 245 / 82 / 7 / 7 |

The unmatched dams are mostly off-stream storage; the largest are Diamond Valley Lake, O'Neill Forebay, Robert A. Skinner and Clifton Court Forebay. They regulate no natural reach here.

A reach is regulated when dams control at least 50% of its area: 6,445 reaches, 8,085 km, 2.8% of the length drawn. The card names the dam with the most storage among those controlling at least 25% of the controlled area, plus the nearest one.

**Destinations.** Based on the subbasin (HUC8) of the terminal reach. Local San Francisco Bay streams are "Pacific Ocean, through San Francisco Bay". HUC 1803 is always "Tulare / Closed Basin", including the Kings River flood path to the San Joaquin. "Great Basin Sinks" includes the Mojave playas and Goose Lake.

| Destination | km |
|---|---|
| Pacific Ocean | 93,692 |
| SF Bay via the Delta | 83,362 |
| Great Basin Sinks | 67,624 |
| Tulare / Closed Basin | 26,222 |
| Salton Sea | 11,491 |
| Colorado River / Gulf | 7,918 |

**Hand corrections.** The lower American River is unnamed in V2.1 and is named by `LevelPathI`. The polygons of Lake Oroville and the main body of Shasta Lake are unnamed and are named by COMID. (Before, the Shasta Lake label sat on a 2 km² piece below the dam.) Diamond Valley Lake is not in the NHD snapshot, so it has a label but no polygon.

**Key aqueducts** (merged from GNIS names): California Aqueduct 651 km, Los Angeles Aqueduct 522 km (first and second), Delta-Mendota Canal 186 km, All-American Canal 128 km.

**Tracing.** Reaches are numbered depth-first, so an upstream tree is one id range. 3,846 side-channel links add the range that feeds them. The widest lookup takes about 1 ms.

## Validation (`pipeline/validate.py`): 9 of 9 pass

| Case | Reaches | Origin at the lowest reach | Dam | Destination | Result |
|---|---|---|---|---|---|
| American River below Folsom Dam | 41 | Sierra Nevada 82.1%, Sierra foothills 14.0%, Coast Range 0% | Folsom Dam | SF Bay via the Delta | Pass |
| Upper Sacramento River above Shasta Dam | 65 | Cascades & Modoc 78%, Klamath 22% | | SF Bay via the Delta | Pass |
| Kern River | 246 | Sierra Nevada 82.2%, Sierra foothills 13.2%, Coast Range 0% | Isabella Dam | Tulare / Closed Basin | Pass |
| Owens River | 106 | Great Basin 53%, Sierra Nevada 36% | Long Valley | Great Basin Sinks; reaches the LA Aqueduct | Pass |
| Russian River | 146 | Coast Range 89.7%, Klamath 10.3%, Sierra foothills 0% | | Pacific Ocean | Pass |
| Putah Creek below Monticello Dam | 5 | Coast Range 97.1%, Sierra foothills 0% | Monticello Dam | SF Bay via the Delta | Pass |
| Tuolumne River below Don Pedro | 66 | Sierra Nevada 72.1%, Sierra foothills 18.7%, Coast Range 0% | Don Pedro | SF Bay via the Delta | Pass |
| Stanislaus River below New Melones | 69 | Sierra Nevada 67.6%, Sierra foothills 17.1%, Coast Range 0% | New Melones (nearest: Tulloch on 58 reaches) | SF Bay via the Delta | Pass |
| Mokelumne River below Camanche | 18 | Sierra Nevada 48.8%, Sierra foothills 34.1%, Coast Range 0% | Camanche on 16 reaches, none on the last 2 | SF Bay via the Delta | Pass |

Before the split, every "Sierra foothills" figure above was reported as Coast Range. The rest is Central Valley water, unless listed.

The last two Mokelumne reaches (7.6 km) are not regulated. The undammed Cosumnes River joins there, the drainage area grows from 1,803 to 5,116 km², and the dam-controlled share falls from 88% to 36%. The test requires Camanche on every reach above that confluence. La Grange, Goodwin and Woodbridge dams are not in the set of dams above the size threshold, so they are never named.

Origin assertions: Sierra Nevada plus foothills must supply at least 95% of the American and the Kern and 80% of the other three, on every reach, with Coast Range below 0.5%. Coast Range must supply at least 85% of the Russian River at its mouth and 95% of Putah Creek, with no foothill water.

Each test must hold on every reach of the case, except the Russian River's origin. EPA puts its headwaters above Ukiah in Level III 78, so 20% of the river by length is Klamath-dominant. The first version of the test demanded every reach and failed. The test now requires Coast Range at the mouth, over more than half the length, and on every reach carrying at least half the final drainage area.

Eight structural checks also pass: 12 major dams snapped, shares sum to 1, no missing origin or destination, every regulated reach names a dam, the Feather River below Oroville names Oroville Dam, trace ids contiguous, tour reaches have the expected river and dam, no foothill source inside the coastal basins (HUC 1801, 1805, 1806, 1807).

## Stat line by length

| Source region | Before | Now | km now |
|---|---|---|---|
| Mojave & Sonoran Deserts | 21.97% | 21.97% | 63,787 |
| Coast Range | 27.91% | 21.60% | 62,706 |
| Sierra Nevada | 15.72% | 15.72% | 45,638 |
| Southern California | 11.30% | 11.30% | 32,808 |
| Klamath Mountains | 8.66% | 8.66% | 25,133 |
| Sierra foothills | | 6.31% | 18,329 |
| Cascades & Modoc | 6.01% | 6.01% | 17,455 |
| Central Valley | 5.22% | 5.22% | 15,168 |
| Great Basin | 3.13% | 3.13% | 9,085 |
| Upper Colorado (out of state) | 0.07% | 0.07% | 199 |

## Payload

| File | Size |
|---|---|
| `ca-rivers.pmtiles` | 24.05 MB (read in ranges) |
| `trace.bin` (gzip) | 1.19 MB |
| `meta.json` | 0.25 MB (0.08 MB gzip; flow data adds 9 kB, 4 kB gzip) |
| `hillshade.webp` (only when switched on) | 0.16 MB |
| `overlay.geojson` | 0.07 MB |
| JavaScript / map worker / flow worker / CSS | 1.06 / 0.50 / 0.01 / 0.08 MB before compression |
| Whole `dist/` | 27.3 MB |

First view loads 1.37 MB of tiles on desktop and 0.52 MB at 390 px.

## App verification (`npm run verify`)

Desktop 1440x900 and mobile emulation 390x844, both pass:

- no console or page errors, no requests to other hosts from the flat map
- PMTiles load (142,843 river features on screen on desktop)
- the Sierra foothills filter draws only that region (10,256 features on desktop), and the legend lists every region without clipped text
- origin filter, dam filter, canal and reservoir toggles work; hillshade loads
- a real click or tap on the American River highlights 2,719 reaches (4,287 km) and shows Folsom Dam, Sierra Nevada, Sierra foothills and SF Bay via the Delta, with no Coast Range
- the tour plays all ten stops and the ending by itself, desktop and mobile; buttons, keys, deep links and exit work
- at all ten stops, on 390x844, 360x640, 1440x900, 1366x768 and 1024x768, 0% of the lit line length lies under the interface, and the card stays at least 26 px away. One exception: at the Owens stop this applies to the river, while the LA Aqueduct must be partly visible and may continue off screen
- the credits fit without scrolling at 1366x768, 1024x768, 1280x720, 1440x900 and 1920x1080
- all four aqueduct labels render; all visible buttons on mobile are at least 40 px
- ready in about 2 s from a local server on this machine's GPU; not tested on a physical phone

- terrain: the button, the compass, right-drag, Ctrl-drag and two-finger tilt switch 3D on and off; Mount Whitney reads 4,274 m on the desktop mesh and no control overlaps another part of the page
- taps on tilted views pick the river under the finger: the American River, and named rivers on Sierra slopes
- with the elevation host blocked, the map and the tour run in 2D and tracing works; once it is back, the same button turns 3D on
- in the tour, taking over by hand or leaving in 3D does not make the view jump

- flow: see "Flow animation"

## Flow animation

**Technique.** A custom WebGL layer in MapLibre draws the light. A worker decodes the river lines from the same tile bytes that MapLibre has already fetched, so there are no extra downloads. Each reach has its start and end distance from the source and its pulse phase in a small texture; the shader moves the light along the line.

- Not chosen: animated dashes (`line-dasharray`) restart at every reach and tile edge, and re-upload on each step. `line-gradient` needs one GeoJSON line per gradient, which is not possible for 150,953 reaches in vector tiles. Drawing through MapLibre's terrain textures worked, but cost about three times as much per frame.
- **Tiles are unchanged.** `ca-rivers.pmtiles` and `trace.bin` are the same files as before, so the 150,953 reaches and all trace ids are the same. `meta.json` gained one field, `flow`, written by `pipeline/flow.py`.
- **In 2D** the map is kept as pictures below and above the light. While the map rests, only the light is redrawn.
- **In 3D** the light is drawn on the same mesh as the terrain, with the same depth buffer and a small lift. Ridges hide it, and it does not flicker against the ground.

**Direction.** The tile lines follow NHDPlus digitizing order. Of 135,890 connected pairs of reaches, 135,806 meet end to start within 1 m. The other 84 are gaps where a river runs outside California. None look reversed. 12,159 streams have no network connection; of those with more than 60 m of relief, 94.6% run downhill in the elevation data. The 474 that climb more than 30 m are listed in `meta.flow.uphill` and play the other way.

**Distance from the source.** Added up from the trace table in the browser. `meta.flow.inflow` gives 416 reaches a starting distance: rivers that enter from another state (longest 2,632 km, the Colorado) and rivers that continue below a gap. Against a separate calculation in the pipeline, 98.9% of reaches agree within 1 km; the largest difference is 29 km, on side channels. This affects timing only, not color or direction.

**Intro.** 6.3 s: 5.6 s from the sources to the end of the longest river, then 0.7 s for canals and labels. The distance scale is logarithmic, because most streams are short. It starts when the first tiles are ready, and later tiles join at the current point.

**Speed by stream order.** 0.34 pulses per second everywhere. The distance between pulses grows from 80 px (order 1) to 190 px (order 8), so the light moves at about 27 px/s on small streams and 65 px/s on the largest. Phase is continuous along each river.

**Canals and aqueducts stay still.** They are not part of the natural network, and their direction is not reliable in the data.

**Saving power.** 30 frames per second at rest, nothing while the tab is hidden, and four quality levels (30, 30, 24 and 15 frames per second, with fewer small streams at the wider zooms). No test on this machine left the top level. During a pan or zoom below zoom 7, only streams of order 3 and up carry light.

Flow checks in `npm run verify`:

- the intro starts, grows and ends within its time, on desktop and phone, also with delayed tiles; wheel, key, 3D and tour each skip it
- the picture keeps changing after the intro, in 2D, close up, in a trace and in 3D, and stops when paused or hidden
- with reduced motion there is no intro and no movement until the play button is pressed
- direction: the Sacramento must run south, the American west and the San Joaquin north. The test checks the line's heading and phase, then compares brightness along the river in two frozen frames 0.12 pulses apart. The light moved 21, 17 and 18 px the right way (expected about 18). At all 631 joints on screen, distance grows downstream

Limits:

- the 3D part uses MapLibre internals (`map.terrain.tileManager`), so a MapLibre upgrade can break it
- if the browser loses its WebGL context (rare), the flat map and the flow come back by themselves. In 3D the ground stays partly blank until the page is reloaded; the version before this change did the same
- not tested on a physical phone

## 3D terrain

- **Elevation:** `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`, no key, `Access-Control-Allow-Origin: *` on GET. Exaggeration 2 on desktop, 1.8 on phones; source zoom up to 12 and 11.
- **Relief in 3D** is lit in the browser from the same tiles, plus a slight tint by height. The static `hillshade.webp` is used on the flat map only. Land outside California and the sea floor are dimmed.
- **Tour camera:** `export.py` writes `frame` for each stop, the 3D convex hull of the lit lines (lon, lat, metres). `fit()` in `src/tour.ts` projects it with the exaggeration, so peaks count towards the framing. During the tour the camera center stays at sea level; the framing then does not depend on which elevation tiles have loaded.
- **Picking:** a river hidden behind a ridge is skipped when a visible one is in reach.

| Stop | Pitch | Bearing | | Stop | Pitch | Bearing |
|---|---|---|---|---|---|---|
| Shasta | 60 | 25 | | Kern | 62 | 20 |
| Feather | 62 | 45 | | Owens | 65 | -75 |
| American | 65 | 80 | | California Aqueduct | 55 | 135 |
| Delta | 55 | -30 | | Colorado | 55 | 10 |
| Tuolumne | 65 | 70 | | Russian | 60 | 20 |

The ending has pitch 20, bearing 0.

Frame times in milliseconds with the flow running (median / 95th percentile), RTX 5060 laptop GPU, 60 Hz. The phone column is Chromium emulation with 4x CPU throttling on the same GPU, not a real phone.

| View | Desktop 1440x900 | Phone 390x844 |
|---|---|---|
| Statewide 2D, idle | 16.7 / 16.8 | 16.7 / 16.7 |
| Statewide 2D, panning | 16.7 / 33.4 | 16.7 / 33.4 |
| Sierra 3D, idle | 16.7 / 16.8 | 16.7 / 16.7 |
| Sierra 3D, panning | 16.7 / 16.7 | 16.7 / 33.3 |
| Sierra 3D, turning and zooming | 16.7 / 16.7 | 16.7 / 16.8 |

The flow itself is drawn 25 to 30 times per second at rest and about 50 to 60 times while the map moves. Single longer frames remain, up to 217 ms, when new tiles arrive. Measured GPU time per desktop frame: 8 ms in the intro, 7 ms for the resting state view, 13 ms in 3D (10 ms of that is the map itself).

## Guided tour

| Stop | COMID | Origin by drainage area | Controlling dam | km upstream in California |
|---|---|---|---|---|
| Shasta Lake (Sacramento River at Shasta Dam) | 2782699 | Cascades & Modoc 78%, Klamath 22% | Shasta Dam | 7,615 |
| Feather River | 7968453 | Sierra Nevada 77%, Cascades & Modoc 17%, foothills 3%, Great Basin 3% | Oroville Dam | 6,914 |
| American River | 15025029 | Sierra Nevada 86%, foothills 14% | Folsom Dam | 4,161 |
| Delta (Sacramento + San Joaquin) | 15048261, 1889636 | Sierra Nevada 34%, Central Valley 20%, Cascades & Modoc 18%, foothills 15% | Shasta Dam; Don Pedro Main | 62,661 |
| Tuolumne River | 17078813 | Sierra Nevada 86%, foothills 14% | Don Pedro Main | 3,128 |
| Kern River | 17170112 | Sierra Nevada 82%, foothills 13%, Central Valley 5% | Isabella Dam | 4,176 |
| Owens River | 20267099 | Great Basin 57%, Sierra Nevada 43% | Long Valley | 1,510 |
| California Aqueduct | canal | none | none | 651 mapped |
| Colorado River at Imperial Dam | 10005034 | Upper Colorado 86%, deserts 11%, Great Basin 3% | Hoover Dam | 4,206 |
| Russian River | 8272933 | Coast Range 90%, Klamath 10% | none (17% of area above tributary dams) | 2,925 |

Where the data differs from the usual story:

- Don Pedro is on the Tuolumne, not the San Joaquin. No single dam controls 25% of the San Joaquin side's dam-controlled area at the Delta, so the reach inherits its dam from the largest controlled inflow. New Melones stores more (2.87 against 2.30 million acre-feet) and Friant has slightly more land above it (4,112 against 3,972 km²), so the caption does not say "largest".
- The Pit and McCloud alone are controlled by Pit No. 3 and McCloud dams, not Shasta, which lies downstream. The stop therefore traces the Sacramento at Shasta Dam and also lights the upper Sacramento.
- The Owens basin is mostly Great Basin by area, not Sierra Nevada. That says nothing about where most of its water comes from.
- The Russian River counts as undammed at its mouth, but one of its 146 reaches (COMID 8268283, just below the East Fork) is 50.2% controlled by Coyote Valley Dam and counts as regulated.

Trace cards read half-percent steps from `trace.bin`; the tour reads exact shares, so the two can differ by one point.

**Palette.** Sierra foothills changed from `#3d86ff` to `#22a6a6`. Color distance (OKLab x 100, Machado 2009 at full strength; 8 or more is easy to separate):

| Foothills against | Normal, before / now | Red-blind, before / now | Green-blind, before / now |
|---|---|---|---|
| Sierra Nevada | 16.6 / 14.4 | 17.2 / 14.1 | 17.3 / 13.7 |
| Cascades & Modoc | 14.3 / 24.2 | 1.4 / 16.0 | 7.9 / 13.1 |
| Great Basin | 12.8 / 17.1 | 10.7 / 12.6 | 13.7 / 12.6 |

Its closest color overall is now Southern California for green-blind viewers (8.3); the two never touch on the map. Still close, and unchanged: Sierra Nevada and Great Basin (3.6 green-blind), Klamath and deserts (3.3), Cascades and Great Basin (5.8), Coast Range and Upper Colorado (4.2).

## Film

`ca-river-origins.mp4`: H.264, 1080x1920, 30 fps, 390 frames, 13.0 s, yuv420p, faststart, no audio, 20.7 MB.

## Visual notes against Milan's video

- Close: near-black canvas, charcoal silhouette, bright cores with soft glow, networks growing inland from their outlets, type layout and live counter.
- Different: ten regions instead of four, so the picture is busier and the legend needs two columns.
- Different: Milan holds one view. The push-in crops the state, so the top of the map fades behind the type.
- The Sacramento stem is violet because Cascades & Modoc leads Sierra Nevada by 29% to 28% at its mouth. Sierra Nevada and foothills together supply 40%, but color follows the single largest region. The card calls it mixed; the line color alone does not.
- Sierra foothills are teal, a darker neighbor of the Sierra Nevada blue. In red-blind and green-blind simulation they turn grey while the Sierra, Cascades and Great Basin stay blue.
- The film's closing line lists the four largest regions, so Sierra foothills (6%) appears in the legend and on the map but not there.
- A few valley streams look broken where their water passes through unnamed canals.
- On a phone at state zoom, only two of the four aqueduct labels fit. The others appear one zoom step in.
