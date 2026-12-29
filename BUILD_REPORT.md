# Build report

Built 2026-12-29. All counts come from `pipeline/` output.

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
| Terrain Tiles (hillshade only) | Terrarium z8 | https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png |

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
| Cascades & Modoc | 4 Cascades; 9 Eastern Cascades Slopes and Foothills |
| Klamath Mountains | 78 Klamath Mountains/California High North Coast Range |
| Coast Range | 1 Coast Range; 6 Central California Foothills and Coastal Mountains |
| Southern California | 8 Southern California Mountains; 85 Southern California/Northern Baja Coast |
| Central Valley | 7 Central California Valley |
| Mojave & Sonoran Deserts | 14 Mojave Basin and Range; 81 Sonoran Basin and Range |
| Great Basin | 13 Central Basin and Range; 80 Northern Basin and Range; any other code inside VPU 16 |
| Upper Colorado (out of state) | every other code inside VPU 14 and 15 (Rockies, Colorado Plateaus, Wyoming Basin, Arizona) |

Level III 6 also covers the low Sierra foothills, so foothill streams on the east side of the Central Valley are colored "Coast Range". That follows the grouping rule; it is not a routing error.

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

**Hand corrections.** The lower American River is unnamed in V2.1 and is named by `LevelPathI`. Lake Oroville's polygon is unnamed and is named by COMID. Diamond Valley Lake is not in the NHD snapshot, so it has a label but no polygon.

**Key aqueducts** (merged from GNIS names): California Aqueduct 651 km, Los Angeles Aqueduct 522 km (first and second), Delta-Mendota Canal 186 km, All-American Canal 128 km.

**Tracing.** Reaches are numbered depth-first, so an upstream tree is one id range. 3,846 side-channel links add the range that feeds them. The widest lookup takes about 1 ms.

## Validation (`pipeline/validate.py`): 6 of 6 pass

| Case | Reaches | Origin at the lowest reach | Dam | Destination | Result |
|---|---|---|---|---|---|
| American River below Folsom Dam | 41 | Sierra Nevada 82% | Folsom Dam | SF Bay via the Delta | Pass |
| Upper Sacramento River above Shasta Dam | 65 | Cascades & Modoc 78%, Klamath 22% | | SF Bay via the Delta | Pass |
| Kern River | 246 | Sierra Nevada 82% | Isabella Dam | Tulare / Closed Basin | Pass |
| Owens River | 106 | Great Basin 53%, Sierra Nevada 36% | Long Valley | Great Basin Sinks; reaches the LA Aqueduct | Pass |
| Russian River | 146 | Coast Range 90% | | Pacific Ocean | Pass |
| Putah Creek below Monticello Dam | 5 | Coast Range 97% | Monticello Dam | SF Bay via the Delta | Pass |

Each test must hold on every reach of the case, except the Russian River's origin. EPA puts its headwaters above Ukiah in Level III 78, so 20% of the river by length is Klamath-dominant. The first version of the test demanded every reach and failed. The test now requires Coast Range at the mouth, over more than half the length, and on every reach carrying at least half the final drainage area.

Six structural checks also pass: 12 major dams snapped, shares sum to 1, no missing origin or destination, every regulated reach names a dam, the Feather River below Oroville names Oroville Dam, trace ids contiguous.

## Stat line by length

27.9% Coast Range, 22.0% Mojave & Sonoran Deserts, 15.7% Sierra Nevada, 11.3% Southern California, 8.7% Klamath Mountains, 6.0% Cascades & Modoc, 5.2% Central Valley, 3.1% Great Basin, 0.07% Upper Colorado.

## Payload

| File | Size |
|---|---|
| `ca-rivers.pmtiles` | 24.04 MB (read in ranges) |
| `trace.bin` (gzip) | 1.19 MB |
| `meta.json` | 0.21 MB |
| `hillshade.webp` (only when switched on) | 0.16 MB |
| `overlay.geojson` | 0.07 MB |
| JavaScript / worker / CSS | 1.02 / 0.50 / 0.08 MB before compression |
| Whole `dist/` | 27.3 MB |

First view loads 1.37 MB of tiles on desktop and 0.52 MB at 390 px.

## App verification (`npm run verify`)

Desktop 1440x900 and mobile emulation 390x844, both pass:

- no console or page errors, no requests to other hosts
- PMTiles load (142,843 river features on screen on desktop)
- origin filter, dam filter, canal and reservoir toggles work; hillshade loads
- a real click or tap on the American River highlights 2,719 reaches (4,287 km) and shows Folsom Dam, Sierra Nevada and SF Bay via the Delta
- all four aqueduct labels render; all visible buttons on mobile are at least 40 px
- ready in about 2 s from a local server on this machine's GPU; not tested on a physical phone

## Film

`ca-river-origins.mp4`: H.264, 1080x1920, 30 fps, 390 frames, 13.0 s, yuv420p, faststart, no audio, 20.8 MB.

## Visual notes against Milan's video

- Close: near-black canvas, charcoal silhouette, bright cores with soft glow, networks growing inland from their outlets, type layout and live counter.
- Different: nine regions instead of four, so the picture is busier and the legend needs two columns.
- Different: Milan holds one view. The push-in crops the state, so the top of the map fades behind the type.
- The Sacramento stem is violet because Cascades & Modoc leads Sierra Nevada by 29% to 28% at its mouth. The card calls it mixed; the line color alone does not.
- A few valley streams look broken where their water passes through unnamed canals.
- On a phone at state zoom, only two of the four aqueduct labels fit. The others appear one zoom step in.
