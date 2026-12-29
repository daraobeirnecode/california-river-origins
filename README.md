# Where California's rivers come from

An interactive map and a 13-second vertical film of every NHDPlus V2.1 stream in California (150,953 reaches, 290,308 km), colored by where the water originates. Tap a river to light up everything upstream and see its origin mix, controlling dam and destination.

**By length:** 28% Coast Range, 22% Mojave & Sonoran Deserts, 16% Sierra Nevada, 11% Southern California, 9% Klamath Mountains, 6% Cascades & Modoc, 5% Central Valley, 3% Great Basin.

These are shares of stream *length*, not water volume. Many desert washes are dry most of the year.

## Run

```bash
npm install
npm run dev        # development
npm run build      # type check and production build in dist/
npm run verify     # Playwright checks, desktop and mobile in parallel
```

The processed data is in `public/data/`, so the app runs without the pipeline. It makes no requests to other hosts.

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
| Cascades & Modoc | 4 Cascades; 9 Eastern Cascades Slopes and Foothills |
| Klamath Mountains | 78 Klamath Mountains/California High North Coast Range |
| Coast Range | 1 Coast Range; 6 Central California Foothills and Coastal Mountains |
| Southern California | 8 Southern California Mountains; 85 Southern California/Northern Baja Coast |
| Central Valley | 7 Central California Valley |
| Mojave & Sonoran Deserts | 14 Mojave Basin and Range; 81 Sonoran Basin and Range |
| Great Basin | 13 Central Basin and Range; 80 Northern Basin and Range; any other code inside VPU 16 |
| Upper Colorado (out of state) | every other code inside VPU 14 and 15 (Rockies, Colorado Plateaus, Wyoming Basin, Arizona) |

Level III 6 also covers the low Sierra foothills, so foothill streams on the east side of the Central Valley are colored "Coast Range". That follows the grouping rule; it is not a routing error.

## Method in short

- **Origin**: local drainage area is assigned to a region and pushed downstream. Side channels get 1% of the flow each, so area is conserved. A dominant share below 65% counts as mixed.
- **Dams**: NID dams at least 50 ft high with at least 1,000 acre-ft, or any dam with at least 10,000 acre-ft. A reach is regulated when such dams control at least 50% of its drainage area.
- **Canals**: drawn separately; natural water is not routed through them. Exception: 156 drawn reaches coded as canal or pipe but carrying a GNIS river name (such as the lower Santa Ana River) are treated as rivers.

Details, counts and limits are in [BUILD_REPORT.md](BUILD_REPORT.md).

## Credits

USGS/EPA NHDPlus V2.1, USACE National Inventory of Dams, EPA Level III Ecoregions, US Census TIGER/Line, Terrain Tiles on AWS (hillshade). Visual style after Milan Janosov's "Which ocean?".
