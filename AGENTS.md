# Agent guide

California rivers colored by origin: Python pipeline, MapLibre web app, Skia film. Read `README.md` for commands and `BUILD_REPORT.md` for method and numbers.

- `pipeline/`: `download` > `prepare` + `hillshade` > `network` > `validate` > `export`, all through `run_all.py`. `film.py` is separate.
- `pipeline/common.py` holds region groups, their display order, colors, destinations and the split of ecoregion 6. `src/` reads them from `public/data/meta.json`; do not copy them.
- `src/trace.ts` reads `trace.bin`. Column order comes from `meta.json`, so always regenerate both together with `export.py`.
- `src/terrain.ts` holds everything about 3D: elevation source, exaggeration, relief, sky, fallback to 2D. 3D is on exactly when the map is tilted (and during the tour, unless switched off there).
- `src/flow.ts` (with `flow-worker.ts` and `widths.ts`) is the intro and the moving light. It decodes the tiles the map already loads, takes directions and distances from `trace.bin` and `meta.flow` (`pipeline/flow.py`), and in 3D uses MapLibre internals: check 3D by eye after a MapLibre upgrade.
- Tile feature id = trace id + 1. Row number in `trace.bin` = trace id.

Rules:

- `pipeline/validate.py` must pass after any change to `prepare.py` or `network.py`. Fix the logic, not the test.
- Run `npm run build` and `npm run verify` after any app change, and look at `tmp/shots/`.
- Never route natural drainage through canals. The one exception is documented in `BUILD_REPORT.md`.
- `verify.mjs` picks a free port. Do not kill processes on fixed ports; other projects run preview servers on this machine.
- Keep `data/raw/`, `data/work/`, `tmp/` and logs out of Git. Do not push or deploy unless Dara asks.
- Update numbers in `README.md` and `BUILD_REPORT.md` when the data changes, and update `HANDOFF.md` at the end of a session.
