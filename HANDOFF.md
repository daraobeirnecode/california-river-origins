# HANDOFF

Updated: 2026-12-29 · Machine: darao · Agent: Claude Code

## Current Status

Map, tap-to-trace, film and a ten-stop guided tour all work. The phone legend is a compact bottom sheet, the Sierra foothills are teal, and the credits fit at laptop heights. Nothing is pushed or deployed.

## Last Completed

Added the tour (`src/tour.ts`, stops in `pipeline/common.py`), tour checks (`scripts/verify-tour.mjs`) and a recorder (`scripts/record-tour.mjs`). Changed the foothills color, reran `network`, `validate` and `export` from cached data, and rendered the film again. Fixed the Shasta Lake label, which sat below the dam. Checked with `pipeline/validate.py` (9 rivers, 8 structural checks), `npm run build`, `npm run verify`, red-blind and green-blind simulations, and a look at every stop.

## Waiting on Dara

- Watch `ca-river-tour.mp4` in the home folder and approve or change the caption wording.
- Accept or change the teal for the Sierra foothills, in the app and the film.
- Accept or change the name "Sierra foothills" for the strip north of Oroville, which lies below the Cascades (2,929 km). Separating it needs EPA Level IV data, a new download.
- Confirm the river-name exception for canals (see BUILD_REPORT, Method choices).
- Decide whether to publish, and where.

## Next Exact Step

Dara watches `ca-river-tour.mp4` in the home folder and says publish or lists changes.
