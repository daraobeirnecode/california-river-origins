# HANDOFF

Updated: 2026-12-29 · Machine: darao · Agent: Claude Code

## Current Status

Map, tap-to-trace, guided tour, 3D terrain and film work, now with moving water. A push to `main` deploys to https://california-river-origins.vercel.app.

## Last Completed

- Intro: the rivers grow from their sources to the sea in 6.3 s when the page loads. Any tap, scroll or key skips it, and `?tour=1` starts without it.
- Flow: light runs downstream on every stream afterwards, in 2D, 3D, traces and the tour (`src/flow.ts`, `src/flow-worker.ts`). Canals and aqueducts stay still. A pause button sits above 3D.
- `meta.json` has a new `flow` field, written by `pipeline/flow.py`. `ca-rivers.pmtiles`, `trace.bin` and all trace ids are unchanged.
- Checked with `npm run build`, `npm run verify` (31 groups pass locally, including new checks for intro, skipping, motion, direction and reduced motion), and a look at the screenshots and videos. The live check of this commit is in `tmp/flow/SUMMARY.md` on this machine (not in Git), with the videos.

## Waiting on Dara

- Look at the intro, the flow and 3D on a real phone. Speed and battery use there are untested; phones were only emulated.
- Say if the flow should be faster, slower, brighter or calmer (`PULSES_PER_S` and `WAVE_PX` in `src/flow.ts`).
- Accept or change the choice that canals and aqueducts do not move.
- 3D downloads elevation tiles: about 16 MB for the whole tour on a phone, 39 MB on desktop. Say if that is too much; a lower `maxzoom` in `src/terrain.ts` cuts it.
- `ca-river-tour.mp4` in the home folder is the old flat tour. The 3D version, without moving water, is `tmp/terrain/tour-3d.mp4`.
- Accept or change the teal for the Sierra foothills, in the app and the film.
- Accept or change the name "Sierra foothills" for the strip north of Oroville, which lies below the Cascades (2,929 km). Separating it needs EPA Level IV data, a new download.
- Confirm the river-name exception for canals (see BUILD_REPORT, Method choices).

## Next Exact Step

Dara opens https://california-river-origins.vercel.app on a phone, watches the intro, taps 3D, then Tour, and reports anything slow, too busy or hard to read.
