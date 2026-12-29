# HANDOFF

Updated: 2026-12-29 · Machine: darao · Agent: Claude Code

## Current Status

Map, tap-to-trace, film and a ten-stop guided tour all work. The repo is ready for a Vercel deployment (`vercel.json`, Vite build only). Nothing is pushed or deployed.

## Last Completed

- Delta caption: names the river each dam sits on, read from the data (new last field of `dams` in `meta.json`). It does not call Don Pedro the largest dam, because the data does not support that (see BUILD_REPORT, Guided tour).
- Owens stop: the camera frames the river and the first part of the LA Aqueduct (`aqueduct_frame_km` in `pipeline/common.py`).
- `VERIFY_URL` runs `npm run verify` against a deployed site. A new check covers byte-range serving of the PMTiles file.
- Checked with `pipeline/validate.py`, `npm run build`, `npm run verify` in both modes (the URL mode against a local preview server, not Vercel), and a look at both stops on desktop and mobile.

`ca-rivers.pmtiles` is unchanged: a rerun gives identical tiles and differs only in a temp path in the metadata.

## Waiting on Dara

- Publish to Vercel.
- `ca-river-tour.mp4` in the home folder shows the old Delta caption and Owens view. Say if it should be recorded again.
- Accept or change the teal for the Sierra foothills, in the app and the film.
- Accept or change the name "Sierra foothills" for the strip north of Oroville, which lies below the Cascades (2,929 km). Separating it needs EPA Level IV data, a new download.
- Confirm the river-name exception for canals (see BUILD_REPORT, Method choices).

## Next Exact Step

Dara deploys, then runs `npm run verify` with `VERIFY_URL` set to the live address. `byteRanges` must pass.
