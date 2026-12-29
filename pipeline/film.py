"""Step 6: render the 9:16 film (1080x1920, 30 fps, 13 s, silent) deterministically.

Every frame is a pure function of its number, so frames render in parallel and
two runs give the same pixels. Usage:
  python pipeline/film.py out.mp4            full film
  python pipeline/film.py --frames 60,200    single frames to tmp/film/*.png
"""
from __future__ import annotations

import argparse
import logging
import math
import subprocess
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
import skia
from scipy.ndimage import gaussian_filter, zoom

from common import CANAL_TYPES, ORIGINS, ROOT, WORK, find, read_lakes, setup_logging

LOG = logging.getLogger("film")
W, H, FPS, FRAMES = 1080, 1920, 30, 390
CRS = "EPSG:3310"                       # California Albers: the state stands upright
DRAW0, DRAW1 = 0.7, 6.0                 # rivers draw in
PUSH0, PUSH1 = 6.3, 10.3                # camera push-in
END0 = 10.4                             # final stat line fades in
STATE_VIEW = (-119.45, 37.27, 1.0)      # lon, lat, zoom factor
CLOSE_VIEW = (-120.75, 38.25, 2.45)
MAP_CY = 1215.0                         # screen y of the camera centre
ORIGIN_ORDER = [3, 0, 2, 1, 4, 5, 6, 7, 8]   # legend and draw-in order
FEATURE = 0                             # Sierra Nevada is the counter in the top-right corner
RIVER_LABELS = [("Sacramento R.", -122.02, 39.35), ("Feather R.", -121.62, 39.12), ("American R.", -121.28, 38.555),
                ("San Joaquin R.", -121.02, 37.42), ("The Delta", -121.62, 38.04)]
LAKE_LABELS = ["Lake Oroville", "Folsom Lake", "Lake Tahoe", "Lake Berryessa", "New Melones Lake", "Don Pedro Reservoir",
               "Mono Lake", "San Luis Reservoir", "Clear Lake", "Lake Almanor", "Millerton Lake"]

S: dict[str, object] = {}               # per-process scene


def ease(t: float, a: float, b: float) -> float:
    """Smootherstep from 0 at time a to 1 at time b."""
    x = min(1.0, max(0.0, (t - a) / (b - a)))
    return x * x * x * (x * (6 * x - 15) + 10)


def rgb(hex_color: str) -> tuple[float, float, float]:
    return tuple(int(hex_color[i : i + 2], 16) / 255 for i in (1, 3, 5))  # type: ignore[return-value]


def add_geom(path: skia.Path, geom: shapely.Geometry, close: bool = False) -> None:
    """Append a (multi)line or polygon to a Skia path."""
    for part in shapely.get_parts(geom):
        rings = [part.exterior, *part.interiors] if part.geom_type == "Polygon" else [part]
        for ring in rings:
            xy = shapely.get_coordinates(ring)
            path.addPoly([skia.Point(float(x), float(-y)) for x, y in xy], close)


def load_scene() -> None:
    """Prepare geometry, reveal times and fonts once per worker process."""
    n = pd.read_parquet(WORK / "network.parquet")
    lines = gpd.read_parquet(WORK / "ca_lines.parquet").to_crs(CRS).set_index("COMID")
    d = n[n.drawn].sort_values("COMID").reset_index(drop=True)
    d["km"] = lines.km.reindex(d.COMID).values
    # Reveal: each origin grows inland from its outlets, ranked by distance to the outlet.
    dist = d.PATHLENGTH.fillna(pd.Series((d.COMID.astype("int64") * 7919 % 1000) / 1000 * 300, index=d.index))
    rank = dist.groupby(d.origin).rank(pct=True, method="first")
    slot = d.origin.map({o: i for i, o in enumerate(ORIGIN_ORDER)})
    span = (DRAW1 - DRAW0) * 0.62
    start = DRAW0 + slot / (len(ORIGIN_ORDER) - 1) * (DRAW1 - DRAW0 - span)
    d["t"] = start + rank**0.85 * span
    order = d.STREAMORDE.fillna(1).clip(1, 7).astype(int)
    close = lines.geometry.reindex(d.COMID).values
    S["coarse"], S["fine"] = shapely.simplify(close, 260), shapely.simplify(close, 90)
    S["d"] = d
    S["group"] = d.origin.values * 100 + order.values * 10 + d.regulated.values.astype(int)
    idx = np.argsort(d.t.values, kind="stable")
    km = d.km.values[idx]
    S["count_t"], S["count_all"] = d.t.values[idx], np.cumsum(km)
    S["count_one"] = np.cumsum(np.where(d.origin.values[idx] == FEATURE, km, 0))
    share = d.groupby("origin").km.sum() / d.km.sum() * 100
    S["share"] = {i: float(share.get(i, 0)) for i in range(len(ORIGINS))}
    S["reg_share"] = float(d.km[d.regulated].sum() / d.km.sum() * 100)
    S["total_km"] = float(d.km.sum())
    S["paths"] = {}

    shore = gpd.read_file(find("cb_state", "cb_2024_us_state_500k.shp"))
    ca = shore[shore.STUSPS == "CA"].to_crs(CRS).geometry.simplify(200).iloc[0]
    p = skia.Path()
    add_geom(p, ca, True)
    p.setFillType(skia.PathFillType.kEvenOdd)
    S["ca"] = p
    lakes = read_lakes().to_crs(CRS)
    lakes = lakes[(lakes.AREASQKM > 2) & lakes.intersects(ca)]
    p = skia.Path()
    for g in lakes.geometry.simplify(80):
        add_geom(p, g, True)
    p.setFillType(skia.PathFillType.kEvenOdd)
    S["lakes"] = p
    big = lakes[lakes.GNIS_NAME.isin(LAKE_LABELS)].sort_values("AREASQKM").drop_duplicates("GNIS_NAME", keep="last")
    pts = big.geometry.representative_point()
    S["lake_pts"] = sorted(zip(big.GNIS_NAME, pts.x, pts.y))
    canals = n[n.in_ca & ~n.drawn & n.FTYPE.isin(CANAL_TYPES) & n.name.notna()]
    p = skia.Path()
    for g in lines.geometry.loc[canals.COMID].simplify(150):
        add_geom(p, g)
    S["canals"] = p
    label = gpd.GeoSeries(gpd.points_from_xy([r[1] for r in RIVER_LABELS], [r[2] for r in RIVER_LABELS]), crs=4326).to_crs(CRS)
    S["river_pts"] = [(r[0], q.x, q.y) for r, q in zip(RIVER_LABELS, label)]
    views = gpd.GeoSeries(gpd.points_from_xy([STATE_VIEW[0], CLOSE_VIEW[0]], [STATE_VIEW[1], CLOSE_VIEW[1]]), crs=4326).to_crs(CRS)
    S["cam"] = [(q.x, q.y) for q in views]
    x0, y0, x1, y1 = ca.bounds
    S["cam"][0] = ((x0 + x1) / 2, (y0 + y1) / 2)
    S["scale"] = min((W - 70) / (x1 - x0), 1270 / (y1 - y0))
    fm = skia.FontMgr()
    S["font"] = {w: fm.matchFamilyStyle("Segoe UI", s) for w, s in {
        "bold": skia.FontStyle.Bold(), "normal": skia.FontStyle.Normal(),
        "semi": skia.FontStyle(600, 5, skia.FontStyle.kUpright_Slant)}.items()}


def group_paths(fine: bool) -> dict[int, skia.Path]:
    """One merged path per (origin, order, regulated) group, for finished reaches."""
    cache = S["paths"]
    if fine not in cache:  # type: ignore[operator]
        geom, group = S["fine" if fine else "coarse"], S["group"]
        out = {}
        for g in np.unique(group):  # type: ignore[arg-type]
            p = skia.Path()
            for x in geom[group == g]:  # type: ignore[index]
                add_geom(p, x)
            out[int(g)] = p
        cache[fine] = out  # type: ignore[index]
    return cache[fine]  # type: ignore[index]


def text(c: skia.Canvas, s: str, x: float, y: float, size: float, color: tuple[float, float, float], alpha: float = 1,
         weight: str = "normal", right: bool = False, halo: bool = False, center: bool = False) -> float:
    """Draw one line of text and return its width."""
    font = skia.Font(S["font"][weight], size)  # type: ignore[index]
    font.setSubpixel(True)
    width = font.measureText(s)
    x = x - width if right else x - width / 2 if center else x
    blob = skia.TextBlob(s, font)
    if halo:
        dark = skia.Color4f(0.016, 0.024, 0.047, 0.9 * alpha)
        c.drawTextBlob(blob, x, y, skia.Paint(Color4f=dark, AntiAlias=True, Style=skia.Paint.kStroke_Style, StrokeWidth=14,
                                             StrokeJoin=skia.Paint.kRound_Join, MaskFilter=skia.MaskFilter.MakeBlur(skia.kNormal_BlurStyle, 5)))
        c.drawTextBlob(blob, x, y, skia.Paint(Color4f=dark, AntiAlias=True, Style=skia.Paint.kStroke_Style, StrokeWidth=5,
                                             StrokeJoin=skia.Paint.kRound_Join))
    c.drawTextBlob(blob, x, y, skia.Paint(Color4f=skia.Color4f(*color, alpha), AntiAlias=True))
    return width


def frame(i: int) -> bytes:
    """Render frame i and return RGB bytes."""
    if not S:
        load_scene()
    t = i / FPS
    k = ease(t, PUSH0, PUSH1)
    drift = 1 + 0.02 * max(0.0, t - PUSH0) / (FRAMES / FPS - PUSH0)
    zoom_f = math.exp(k * math.log(CLOSE_VIEW[2])) * drift
    (ax, ay), (bx, by) = S["cam"]  # type: ignore[misc]
    # Move the centre so that the target glides rather than swings while zooming.
    m = (1 - 1 / zoom_f) / (1 - 1 / CLOSE_VIEW[2]) if zoom_f > 1 else 0
    m = min(1.0, m)
    cx, cy = ax + (bx - ax) * m, ay + (by - ay) * m
    sc = S["scale"] * zoom_f  # type: ignore[operator]

    def view(c: skia.Canvas) -> None:
        c.translate(W / 2, MAP_CY)
        c.scale(sc, sc)
        c.translate(-cx, cy)

    def screen(x: float, y: float) -> tuple[float, float]:
        return W / 2 + (x - cx) * sc, MAP_CY - (y - cy) * sc

    # --- base: silhouette, lakes, canals
    base = skia.Surface(W, H)
    c = base.getCanvas()
    c.clear(skia.Color4f(4 / 255, 6 / 255, 12 / 255, 1))
    a = ease(t, 0.0, 0.7)
    c.save()
    view(c)
    c.drawPath(S["ca"], skia.Paint(Color4f=skia.Color4f(*rgb("#141821"), a), AntiAlias=True))
    lake_a = ease(t, 4.6, 6.2)
    if lake_a:
        c.drawPath(S["lakes"], skia.Paint(Color4f=skia.Color4f(*rgb("#1d4468"), 0.9 * lake_a), AntiAlias=True))
        dash = skia.DashPathEffect.Make([7 / sc, 4 / sc], 0)
        c.drawPath(S["canals"], skia.Paint(Color4f=skia.Color4f(*rgb("#8ea3b8"), 0.62 * lake_a), AntiAlias=True,
                                           Style=skia.Paint.kStroke_Style, StrokeWidth=(1.0 + 0.5 * k) / sc, PathEffect=dash))
    c.restore()
    img = base.makeImageSnapshot().toarray(colorType=skia.kRGBA_8888_ColorType)[..., :3].astype(np.float32) / 255

    # --- rivers: additive light on a black float surface
    info = skia.ImageInfo.Make(W, H, skia.kRGBA_F16_ColorType, skia.kPremul_AlphaType)
    light, hot = skia.Surface.MakeRaster(info), skia.Surface.MakeRaster(info)
    lc, hc = light.getCanvas(), hot.getCanvas()
    for cv in (lc, hc):
        cv.clear(skia.Color4f(0, 0, 0, 1))
        view(cv)
    grow = zoom_f**0.55
    reg_pulse = 1 + 0.35 * ease(t, PUSH0 + 0.6, PUSH0 + 2.0)

    def stroke(path: skia.Path, g: int, alpha: float, flash: float = 0) -> None:
        o, s, reg = g // 100, g // 10 % 10, g % 10
        col = np.array(rgb(str(ORIGINS[o]["color"])))
        width = [0.62, 0.8, 1.05, 1.5, 2.1, 2.9, 3.7][s - 1] * grow
        power = [0.34, 0.5, 0.72, 0.95, 1.0, 1.0, 1.0][s - 1] * min(1.0, 0.8 + 0.2 * zoom_f)
        white = [0.0, 0.03, 0.1, 0.22, 0.34, 0.46, 0.55][s - 1] + 0.16 * reg + flash
        col = col + (1 - col) * min(0.9, white)
        paint = skia.Paint(Color4f=skia.Color4f(*(float(v) for v in col), min(1.0, power * alpha * (reg_pulse if reg else 1) + flash * 0.4)),
                           AntiAlias=True, Style=skia.Paint.kStroke_Style, StrokeWidth=width / sc, StrokeCap=skia.Paint.kRound_Cap,
                           StrokeJoin=skia.Paint.kRound_Join, BlendMode=skia.BlendMode.kPlus)
        lc.drawPath(path, paint)
        if s >= 4 or reg:                       # only stems feed the wide glow
            hc.drawPath(path, paint)

    if t >= DRAW1 + 0.4:
        for g, path in group_paths(k > 0.25).items():
            stroke(path, g, 1)
    elif t > DRAW0:
        age = t - S["d"].t.values  # type: ignore[union-attr]
        # Finished reaches in one bin, the fresh front in four brighter bins.
        bins = np.select([age <= 0, age < 0.07, age < 0.15, age < 0.27, age < 0.4], [-1, 0, 1, 2, 3], 4)
        geom, key = S["coarse"], S["group"] * 10 + bins  # type: ignore[operator]
        for u in np.unique(key[bins >= 0]):
            p = skia.Path()
            for x in geom[key == u]:  # type: ignore[index]
                add_geom(p, x)
            b = int(u % 10)
            stroke(p, int(u // 10), [0.55, 0.9, 1, 1, 1][b], [0.45, 0.36, 0.22, 0.1, 0][b])

    def pixels(surface: skia.Surface) -> np.ndarray:
        return surface.makeImageSnapshot().toarray(colorType=skia.kRGBA_F32_ColorType)[..., :3]

    core, stems = pixels(light), pixels(hot)

    def blur(a: np.ndarray, sigma: float, step: int) -> np.ndarray:
        small = a[: H // step * step, : W // step * step].reshape(H // step, step, W // step, step, 3).mean((1, 3))
        small = gaussian_filter(small, (sigma / step, sigma / step, 0), truncate=3)
        return zoom(small, (step, step, 1), order=1, mode="nearest", grid_mode=True)

    glow = 0.42 * blur(core, 3.2 * grow, 2) + 0.75 * blur(stems, 7 * grow, 4) + 0.5 * blur(stems, 22 * grow, 8)
    lit = core + glow
    # Soft shoulder: keep hue in the mid-tones, let dense confluences burn towards white.
    peak = lit.max(2, keepdims=True)
    mapped = np.where(peak > 0.7, 0.7 + 0.3 * (1 - np.exp(-(peak - 0.7) / 0.6)), peak)
    lit = lit * mapped / np.maximum(peak, 1e-6)
    lit += (1 - lit) * np.clip((peak - 0.95) * 0.28, 0, 0.6)
    img = img * (1 - np.clip(lit.max(2, keepdims=True), 0, 1) * 0.85) + lit

    # --- dark fades behind the type
    y = np.arange(H, dtype=np.float32)[:, None, None]
    veil = np.clip((810 - y) / 190, 0, 1) * 0.985 * ease(t, PUSH0 - 0.1, PUSH0 + 1.3)
    end = ease(t, END0, END0 + 0.8)
    veil = np.maximum(veil, np.clip((y - 1560) / 150, 0, 1) * 0.92 * end)
    bg = np.array([4, 6, 12], dtype=np.float32) / 255
    img = img * (1 - veil) + bg * veil
    # Labels sit on the graded picture so they never glow.
    out = np.dstack([np.clip(img * 255 + 0.5, 0, 255).astype(np.uint8), np.full((H, W), 255, np.uint8)]).copy(order="C")
    c = skia.Canvas(out, colorType=skia.kRGBA_8888_ColorType)

    lab = ease(t, PUSH1 - 1.3, PUSH1 - 0.3)
    if lab:
        for name, x, yy in S["lake_pts"]:  # type: ignore[union-attr]
            px, py = screen(x, yy)
            if 60 < px < W - 60 and 800 < py < 1540:
                text(c, name, px, py - 10, 25, rgb("#cfe4f7"), lab, "semi", halo=True, center=True)
        for name, x, yy in S["river_pts"]:  # type: ignore[union-attr]
            px, py = screen(x, yy)
            if 60 < px < W - 60 and 800 < py < 1540:
                text(c, name, px, py, 27, (1, 1, 1), lab, "semi", halo=True, center=True)

    # --- type
    a = ease(t, 0.1, 0.8)
    left = 54
    text(c, "Where California's", left, 268, 66, (1, 1, 1), a, "bold")
    text(c, "rivers come from", left, 342, 66, (1, 1, 1), a, "bold")
    text(c, "every stream, colored by where its water originates", left, 390, 29, (0.92, 0.94, 0.97), a)
    pos = int(np.searchsorted(S["count_t"], t, side="right")) - 1
    if pos >= 0:
        pct = 100 * S["count_one"][pos] / S["count_all"][pos]  # type: ignore[index]
        b = ease(t, DRAW0, DRAW0 + 0.4)
        text(c, f"{pct:.0f}% Sierra Nevada", W - left, 262, 42, rgb(str(ORIGINS[FEATURE]["color"])), b, "bold", right=True)
        text(c, "of river length drawn", W - left, 298, 25, (0.55, 0.58, 0.64), b, right=True)
    y0 = 432
    legend = [o for o in ORIGIN_ORDER if o != 8]
    for j, o in enumerate(legend):
        aa = a * (0.45 + 0.55 * ease(t, DRAW0 + j * 0.2, DRAW0 + j * 0.2 + 0.5))
        text(c, str(ORIGINS[o]["name"]), left + (j // 4) * 300, y0 + j % 4 * 36, 27, rgb(str(ORIGINS[o]["color"])), aa)
    grey = (0.46, 0.49, 0.55)
    text(c, "USGS NHDPlus V2.1  ·  USACE National Inventory of Dams", left, 582, 19, grey, a)
    text(c, "EPA Level III Ecoregions  ·  regions grouped by our rule", left, 606, 19, grey, a)
    if end:
        top = sorted(((v, o) for o, v in S["share"].items()), reverse=True)[:4]  # type: ignore[union-attr]
        text(c, "By length", W / 2, 1706, 27, (0.62, 0.65, 0.71), end, center=True)
        font = skia.Font(S["font"]["bold"], 34)  # type: ignore[index]
        cells = [[(f"{v:.0f}% {ORIGINS[o]['name']}", rgb(str(ORIGINS[o]["color"]))) for v, o in top[r : r + 2]] for r in (0, 2)]
        for r, row in enumerate(cells):
            width = sum(font.measureText(s) for s, _ in row) + 44
            x = (W - width) / 2
            for s, col in row:
                x += text(c, s, x, 1752 + r * 46, 34, col, end, "bold") + 44
        text(c, f"{S['total_km']:,.0f} km of streams  ·  {S['reg_share']:.0f}% dam-regulated", W / 2, 1846, 25, (0.78, 0.81, 0.86), end, center=True)
    c.flush() if hasattr(c, "flush") else None
    return out[..., :3].tobytes()


def main() -> None:
    setup_logging()
    ap = argparse.ArgumentParser()
    ap.add_argument("out", nargs="?", default=str(ROOT / "tmp" / "film.mp4"))
    ap.add_argument("--frames")
    ap.add_argument("--workers", type=int, default=10)
    args = ap.parse_args()
    pick = [int(x) for x in args.frames.split(",")] if args.frames else range(FRAMES)
    with ProcessPoolExecutor(min(args.workers, len(pick)), initializer=load_scene) as pool:
        if args.frames:
            from PIL import Image
            folder = ROOT / "tmp" / "film"
            folder.mkdir(parents=True, exist_ok=True)
            for i, raw in zip(pick, pool.map(frame, pick)):
                Image.frombytes("RGB", (W, H), raw).save(folder / f"{i:04d}.png")
            return
        cmd = ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-an",
               "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-pix_fmt", "yuv420p",
               "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart", args.out]
        enc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
        assert enc.stdin
        for i, raw in enumerate(pool.map(frame, pick, chunksize=3)):
            enc.stdin.write(raw)
            if i % 60 == 0:
                LOG.info("frame %d/%d", i, FRAMES)
        enc.stdin.close()
        if enc.wait():
            raise RuntimeError("ffmpeg failed")
    LOG.info("wrote %s (%.1f MB)", args.out, Path(args.out).stat().st_size / 1e6)


if __name__ == "__main__":
    main()
