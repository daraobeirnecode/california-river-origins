# HANDOFF

Updated: 2026-12-29 · Machine: darao · Agent: Claude Code

## Current Status

Map, tap-to-trace, film and guided tour work, now with 3D terrain. A push to `main` deploys to https://california-river-origins.vercel.app.

## Last Completed

- 3D terrain (`src/terrain.ts`): 3D button, tilt and rotate by mouse or two fingers, compass, relief lit from the same elevation tiles, sky and fog, fallback to 2D when the tiles do not load.
- The tour runs in 3D, with a tilted camera per stop. `meta.json` has a new `frame` field per stop for the camera; `export.py` writes it. `ca-rivers.pmtiles` and `trace.bin` are unchanged. The field was added to `meta.json` with the functions in `export.py`, without re-tiling.
- Tapping a river works on tilted views and skips rivers hidden behind a ridge.
- Checked with `npm run build`, `npm run verify` (23 groups pass locally, including new terrain checks) and a look at the screenshots of every stop on desktop and phone. The live check of this commit is in `tmp/terrain/SUMMARY.md` on this machine (not in Git).

## Waiting on Dara

- Look at 3D on a real phone. Speed there was only tested in emulation.
- 3D downloads elevation tiles: about 16 MB for the whole tour on a phone, 39 MB on desktop. Say if that is too much; a lower `maxzoom` in `src/terrain.ts` cuts it.
- `ca-river-tour.mp4` in the home folder is the old flat tour. The 3D version is `tmp/terrain/tour-3d.mp4`.
- Accept or change the teal for the Sierra foothills, in the app and the film.
- Accept or change the name "Sierra foothills" for the strip north of Oroville, which lies below the Cascades (2,929 km). Separating it needs EPA Level IV data, a new download.
- Confirm the river-name exception for canals (see BUILD_REPORT, Method choices).

## Next Exact Step

Dara opens https://california-river-origins.vercel.app on a phone, taps 3D, then Tour, and reports anything slow or hard to read.
