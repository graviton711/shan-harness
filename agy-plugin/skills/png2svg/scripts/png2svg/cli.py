"""png2svg CLI: init a project, build the SVG, compare against the reference."""

from __future__ import annotations

import json
import math
import shutil
from pathlib import Path

import numpy as np
import typer
from PIL import Image
from scipy import ndimage

from . import compare as cmp
from .model import Project, load_project, save_project, sha256_file
from .render import RENDERER, render_svg
from .svggen import PROFILES, generate_svg, svg_stats, tight_view_box

app = typer.Typer(add_completion=False, no_args_is_help=True)


def _halo_free(rgba: np.ndarray, background: tuple[int, int, int], bright: bool) -> bool:
    """Whether partial-alpha pixels carry colour instead of a baked halo.

    A fully opaque SVG has no partial-alpha band and therefore no possible
    transparency halo. Treat that as a passing, not empty, measurement.
    """
    arr = np.asarray(rgba, dtype=float)
    alpha = arr[..., 3:] / 255.0
    edge_band = (alpha[..., 0] > 0.02) & (alpha[..., 0] < 0.98)
    if not edge_band.any():
        return True
    flat = arr[..., :3] * alpha + np.array(background) * (1 - alpha)
    if bright:
        fringe = float((flat[edge_band] > 250).all(axis=-1).mean())
    else:
        fringe = float((flat[edge_band] < 5).all(axis=-1).mean())
    return fringe < 0.9


def _estimate_background(img: Image.Image) -> list[int]:
    """Median colour of the 2px border ring."""
    arr = np.asarray(img.convert("RGBA"))
    ring = np.concatenate(
        [
            arr[:2].reshape(-1, 4),
            arr[-2:].reshape(-1, 4),
            arr[:, :2].reshape(-1, 4),
            arr[:, -2:].reshape(-1, 4),
        ]
    )
    return [int(v) for v in np.median(ring, axis=0)]


@app.command()
def init(
    image: Path = typer.Argument(..., exists=True, dir_okay=False),
    project: Path = typer.Option(..., "--project", "-p"),
) -> None:
    """Create a project directory around a source PNG."""
    project.mkdir(parents=True, exist_ok=True)
    (project / "source").mkdir(exist_ok=True)
    dest = project / "source" / image.name
    shutil.copy2(image, dest)
    img = Image.open(dest)
    proj = Project(
        source_path=f"source/{image.name}",
        width=img.width,
        height=img.height,
        sha256=sha256_file(dest),
        background=_estimate_background(img),
        view_box=[0, 0, img.width, img.height],
        shapes=[],
        notes=[f"renderer: {RENDERER}"],
    )
    save_project(project, proj)
    typer.echo(
        f"initialised {project}/project.json "
        f"({img.width}x{img.height}, background={proj.background})"
    )


@app.command()
def build(project: Path = typer.Argument(..., exists=True, file_okay=False)) -> None:
    """Generate generated/current.svg from project.json."""
    proj = load_project(project)
    svg = generate_svg(proj)
    out = project / "generated"
    out.mkdir(exist_ok=True)
    (out / "current.svg").write_text(svg)
    typer.echo(f"wrote {out / 'current.svg'} ({len(svg)} bytes)")


def _geometry_hygiene(proj: Project) -> dict:
    """Detect staircase/sawtooth path soup that fools aggregate IoU and 1x/4x/16x sharpness.

    Any jagged polygon still has decreasing alpha_mid_fraction at 4x/16x, so
    validate must also inspect segment geometry: consecutive short L segments
    forming hairpins (>105 deg reversals) or alternating zig-zag staircases.
    """
    min_dim = max(1, min(proj.width, proj.height))
    short_thresh = max(3.5, 0.005 * min_dim)
    zig_edge_max = max(14.0, 0.02 * min_dim)

    total_segs = 0
    total_lines = 0
    short_lines = 0
    hairpins = 0
    zigzags = 0
    max_nodes = 0
    offending: list[dict] = []

    for sh in proj.shapes:
        d = sh.get("d", [])
        max_nodes = max(max_nodes, len(d))
        cur = None
        start = None
        line_runs: list[list[tuple[float, float, float]]] = []
        cur_run: list[tuple[float, float, float]] = []
        sh_short = 0
        sh_hairpins = 0
        sh_zigzags = 0

        for seg in d:
            cmd = seg[0]
            if cmd == "M":
                if cur_run:
                    line_runs.append(cur_run)
                    cur_run = []
                cur = start = (float(seg[1]), float(seg[2]))
            elif cmd == "L":
                nxt = (float(seg[1]), float(seg[2]))
                total_segs += 1
                total_lines += 1
                if cur is not None:
                    dx, dy = nxt[0] - cur[0], nxt[1] - cur[1]
                    length = math.hypot(dx, dy)
                    if length > 1e-6:
                        if length < short_thresh:
                            short_lines += 1
                            sh_short += 1
                        cur_run.append((dx, dy, length))
                cur = nxt
            elif cmd == "Z":
                if cur is not None and start is not None:
                    dx, dy = start[0] - cur[0], start[1] - cur[1]
                    length = math.hypot(dx, dy)
                    if length > 1e-6:
                        total_segs += 1
                        total_lines += 1
                        if length < short_thresh:
                            short_lines += 1
                            sh_short += 1
                        cur_run.append((dx, dy, length))
                if cur_run:
                    line_runs.append(cur_run)
                    cur_run = []
                cur = start
            elif cmd in ("C", "Q", "A"):
                if cur_run:
                    line_runs.append(cur_run)
                    cur_run = []
                total_segs += 1
                cur = (float(seg[-2]), float(seg[-1]))
        if cur_run:
            line_runs.append(cur_run)

        for run in line_runs:
            turns: list[tuple[float, float, float]] = []
            for i in range(len(run) - 1):
                dx1, dy1, l1 = run[i]
                dx2, dy2, l2 = run[i + 1]
                ang = math.degrees(math.atan2(dx1 * dy2 - dy1 * dx2, dx1 * dx2 + dy1 * dy2))
                turns.append((ang, l1, l2))
                if l1 < zig_edge_max and l2 < zig_edge_max and abs(ang) > 105.0:
                    hairpins += 1
                    sh_hairpins += 1
            for i in range(len(turns) - 1):
                a1, l1, l2 = turns[i]
                a2, _, l3 = turns[i + 1]
                if max(l1, l2, l3) < zig_edge_max and abs(a1) > 25.0 and abs(a2) > 25.0 and (a1 * a2 < 0):
                    zigzags += 1
                    sh_zigzags += 1

        if sh_hairpins > 0 or sh_zigzags > 2 or sh_short >= 12:
            offending.append({
                "id": sh.get("id", "?"),
                "nodes": len(d),
                "short_lines": sh_short,
                "hairpins": sh_hairpins,
                "zigzags": sh_zigzags,
            })

    short_frac = round(short_lines / max(1, total_segs), 4)
    clean = (
        hairpins == 0
        and zigzags <= 3
        and not (short_lines >= 12 and short_frac > 0.25)
    )
    return {
        "geometry_clean": clean,
        "geometry_stats": {
            "total_segments": total_segs,
            "line_segments": total_lines,
            "max_nodes_per_shape": max_nodes,
            "short_line_threshold_px": round(short_thresh, 2),
            "short_line_count": short_lines,
            "short_line_fraction": short_frac,
            "sawtooth_hairpins": hairpins,
            "staircase_zigzags": zigzags,
            "offending_shapes": offending[:10],
        },
    }


def _write_zoom_edges(
    ref: Image.Image,
    render: Image.Image,
    svg: str,
    proj: Project,
    bg: tuple[int, int, int],
    out_dir: Path,
    zoom: int = 4,
    n_crops: int = 3,
) -> Path:
    """Save 4x side-by-side (reference vs true vector render) crops at worst edge regions."""
    ref_rgb = cmp.composite_over(ref, bg)
    ren_4x_rgba = render_svg(svg, proj.width * zoom, proj.height * zoom, supersample=1)
    ren_4x = cmp.composite_over(ren_4x_rgba, bg)

    close = lambda m: ndimage.binary_fill_holes(ndimage.binary_closing(m, np.ones((3, 3))))
    ref_mask = close(cmp.foreground_mask(ref, bg))
    ren_mask = close(cmp.foreground_mask(render, bg))
    ref_edge = cmp.mask_boundary(ref_mask)
    ren_edge = cmp.mask_boundary(ren_mask)

    h, w = ref_mask.shape
    crop_sz = max(64, min(140, min(w, h) // 5))
    half = crop_sz // 2

    score_map = np.zeros((h, w), dtype=float)
    if ref_edge.any() and ren_edge.any():
        dt_ref = ndimage.distance_transform_edt(~ref_edge)
        dt_ren = ndimage.distance_transform_edt(~ren_edge)
        score_map = np.where(ref_edge, dt_ren, 0.0) + np.where(ren_edge, dt_ref, 0.0)
    if score_map.max() <= 0.0 and ref_edge.any():
        score_map = ref_edge.astype(float)

    # Smooth over a small window to find worst edge clusters, then pick spaced centers
    cluster_score = ndimage.uniform_filter(score_map, size=max(9, crop_sz // 4))
    flat_idx = np.argsort(cluster_score.ravel())[::-1]
    centers: list[tuple[int, int]] = []
    min_sep = crop_sz * 0.85
    for idx in flat_idx:
        if cluster_score.ravel()[idx] <= 0.0:
            break
        cy, cx = divmod(int(idx), w)
        if all(math.hypot(cx - ox, cy - oy) >= min_sep for ox, oy in centers):
            centers.append((cx, cy))
            if len(centers) >= n_crops:
                break
    if not centers:
        centers = [(w // 2, h // 2)]

    tile_w = crop_sz * zoom
    tile_h = crop_sz * zoom
    gap = 6
    canvas = Image.new("RGB", (tile_w * 2 + gap, tile_h * len(centers) + gap * (len(centers) - 1)), (40, 44, 58))
    ref_img = Image.fromarray(ref_rgb)
    ren_4x_img = Image.fromarray(ren_4x)

    for row, (cx, cy) in enumerate(centers):
        x0 = max(0, min(w - crop_sz, cx - half))
        y0 = max(0, min(h - crop_sz, cy - half))
        x1 = x0 + crop_sz
        y1 = y0 + crop_sz
        ref_crop = ref_img.crop((x0, y0, x1, y1)).resize((tile_w, tile_h), Image.NEAREST)
        ren_crop = ren_4x_img.crop((x0 * zoom, y0 * zoom, x1 * zoom, y1 * zoom))
        y_off = row * (tile_h + gap)
        canvas.paste(ref_crop, (0, y_off))
        canvas.paste(ren_crop, (tile_w + gap, y_off))

    out_path = out_dir / "zoom-edges.png"
    canvas.save(out_path)
    return out_path


@app.command()
def check(
    project: Path = typer.Argument(..., exists=True, file_okay=False),
    label: str = typer.Option("latest", "--label", "-l"),
    supersample: int = typer.Option(
        4, "--supersample", "-s",
        help="render at Nx and box-downsample; cancels resvg's quarter-pixel "
             "edge quantisation so the metrics score the model, not the "
             "rasteriser. Use 1 to see raw renderer output.",
    ),
) -> None:
    """Build, render, and compare against the reference. Prints metrics."""
    proj = load_project(project)
    svg = generate_svg(proj)
    gen = project / "generated"
    gen.mkdir(exist_ok=True)
    (gen / "current.svg").write_text(svg)

    ref = Image.open(project / proj.source_path)
    render = render_svg(svg, proj.width, proj.height, supersample=supersample)
    out_dir = project / "comparisons" / label
    bg = tuple(proj.background[:3])
    metrics = cmp.compare(ref, render, bg, out_dir=out_dir)
    _write_zoom_edges(ref, render, svg, proj, bg, out_dir)
    metrics["renderer"] = RENDERER
    metrics["supersample"] = supersample
    metrics.update(_geometry_hygiene(proj))
    (out_dir / "metrics.json").write_text(json.dumps(metrics, indent=2) + "\n")
    typer.echo(json.dumps(metrics, indent=2))


@app.command()
def analyse(project: Path = typer.Argument(..., exists=True, file_okay=False)) -> None:
    """First-pass deterministic analysis: components, segments, paint probes.

    Writes analysis/features.json and analysis/overlay.png. Coordinates are
    mask-derived proposals (±0.5px); refine with png2svg.measure before
    committing geometry to the model.
    """
    from .analyse import analyse_image

    proj = load_project(project)
    img = Image.open(project / proj.source_path)
    features, overlay = analyse_image(img, proj.background)
    out = project / "analysis"
    out.mkdir(exist_ok=True)
    (out / "features.json").write_text(json.dumps(features, indent=2) + "\n")
    overlay.save(out / "overlay.png")
    for c in features["components"]:
        kinds = [s["kind"] for s in c["segments"]]
        typer.echo(
            f"component {c['id']}: bbox={c['bbox']} area={c['area_px']} "
            f"paint={c['paint']['kind']} segments="
            f"{kinds.count('line')}L/{kinds.count('arc')}A/{kinds.count('curve')}C "
            f"corners={c['n_corners']}"
        )
        hint = c.get("structure", {}).get("hint")
        if hint:
            typer.echo(f"  structure: {hint}")
    typer.echo(f"wrote {out / 'features.json'} and overlay.png")


@app.command()
def residuals(
    project: Path = typer.Argument(..., exists=True, file_okay=False),
    label: str = typer.Option("latest", "--label", "-l"),
    threshold: float = typer.Option(5.0, "--threshold", "-t"),
) -> None:
    """Localise remaining errors in a saved comparison (colour + edge clusters)."""
    from .residuals import find_residuals

    proj = load_project(project)
    comp_dir = project / "comparisons" / label
    if not (comp_dir / "render.png").exists():
        raise typer.BadParameter(f"no comparison at {comp_dir}; run `check` first")
    ref = Image.open(project / proj.source_path)
    render = Image.open(comp_dir / "render.png")
    rep = find_residuals(ref, render, tuple(proj.background[:3]), threshold)
    (comp_dir / "residuals.json").write_text(json.dumps(rep, indent=2) + "\n")
    typer.echo(json.dumps(rep, indent=2))


@app.command()
def recolor(
    project: Path = typer.Argument(..., exists=True, file_okay=False),
    output: Path = typer.Option(..., "--output", "-o"),
    rotate: float = typer.Option(0.0, "--rotate", help="hue rotation in degrees"),
    mapping: str = typer.Option(
        "", "--map",
        help="anchor remaps '#old=#new,...': each colour gets the Lab delta "
        "of its nearest anchor",
    ),
) -> None:
    """Write a colour-variant copy of a project (geometry untouched)."""
    import colorsys
    import shutil

    from . import compare as cmp_mod

    def hex_rgb(h):
        h = h.lstrip("#")
        return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))

    def to_lab(c):
        arr = np.array([[c]], dtype=float)
        return cmp_mod.linear_to_lab(cmp_mod.srgb_to_linear(arr))[0, 0]

    anchors = []
    if mapping:
        for pair in mapping.split(","):
            old, new = pair.strip().split("=")
            o, nw = hex_rgb(old), hex_rgb(new)
            anchors.append((to_lab(o), np.array(nw, float) - np.array(o, float)))

    def transform(hexc: str) -> str:
        r, g, b = hex_rgb(hexc)
        if anchors:
            lab = to_lab((r, g, b))
            deltas = [(np.linalg.norm(lab - a), d) for a, d in anchors]
            _, delta = min(deltas, key=lambda t: t[0])
            r, g, b = (int(np.clip(v, 0, 255)) for v in (np.array([r, g, b], float) + delta))
        if rotate:
            hh, ll, ss = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
            r, g, b = (
                round(v * 255)
                for v in colorsys.hls_to_rgb((hh + rotate / 360) % 1, ll, ss)
            )
        return f"#{r:02x}{g:02x}{b:02x}"

    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k == "color" and isinstance(v, str):
                    o[k] = transform(v)
                else:
                    walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)

    proj = load_project(project)
    data = proj.to_dict()
    walk(data["model"]["shapes"])
    output.mkdir(parents=True, exist_ok=True)
    (output / "source").mkdir(exist_ok=True)
    shutil.copy2(project / proj.source_path, output / proj.source_path)
    from .model import Project as P

    save_project(output, P.from_dict(data))
    typer.echo(f"wrote colour variant to {output}/project.json")


@app.command()
def validate(project: Path = typer.Argument(..., exists=True, file_okay=False)) -> None:
    """Standalone-SVG validation: XML, security, determinism, scale, halos."""
    import xml.etree.ElementTree as ET

    proj = load_project(project)
    svg = generate_svg(proj)
    report: dict = {"renderer": RENDERER, "checks": {}}
    checks = report["checks"]

    # XML parses and contains no raster/script/external references
    root = ET.fromstring(svg)
    banned = [el.tag.split("}")[-1] for el in root.iter()
              if el.tag.split("}")[-1] in ("image", "script", "foreignObject", "use")]
    refs_ok = "http://www.w3.org/1999/xlink" not in svg.replace(
        'xmlns="http://www.w3.org/2000/svg"', "")
    checks["xml_parses"] = True
    checks["no_raster_or_script"] = not banned and "data:" not in svg and refs_ok
    checks["has_viewbox"] = root.get("viewBox") is not None

    # deterministic re-generation
    checks["deterministic"] = generate_svg(load_project(project)) == svg

    # sharp at 1x/4x/16x: alpha histogram must stay bimodal (few mid values)
    for scale in (1, 4, 16):
        img = render_svg(svg, proj.width * scale, proj.height * scale)
        a = np.asarray(img)[..., 3]
        mid = float(((a > 16) & (a < 240)).mean())
        checks[f"alpha_mid_fraction_{scale}x"] = round(mid, 5)

    # halo check: composite on hard backgrounds, look for bright/dark fringes
    img = render_svg(svg, proj.width, proj.height)
    for name, bgc in [("white", (255, 255, 255)), ("black", (0, 0, 0))]:
        checks[f"halo_free_on_{name}"] = _halo_free(
            np.asarray(img), bgc, bright=name == "white"
        )

    # model complexity & path hygiene
    nodes = sum(len(s["d"]) for s in proj.shapes)
    checks["model_path_nodes"] = nodes
    checks["shapes"] = len(proj.shapes)
    checks.update(_geometry_hygiene(proj))
    checks["semantic_svg"] = svg_stats(svg)
    compact = generate_svg(proj, profile="compact")
    animation = generate_svg(proj, profile="animation")
    checks["compact_svg"] = svg_stats(compact)
    checks["animation_svg"] = svg_stats(animation)
    checks["all_profiles_deterministic"] = all(
        generate_svg(load_project(project), profile=profile)
        == generate_svg(proj, profile=profile)
        for profile in PROFILES
    )

    out = project / "validation-metrics.json"
    out.write_text(json.dumps(report, indent=2) + "\n")
    typer.echo(json.dumps(report, indent=2))
    failed = [k for k, v in checks.items() if v is False]
    if failed:
        typer.echo(f"FAILED: {failed}")
        raise typer.Exit(1)


@app.command()
def export(
    project: Path = typer.Argument(..., exists=True, file_okay=False),
    output: Path = typer.Option(..., "--output", "-o"),
    profile: str = typer.Option(
        "compact",
        "--profile",
        help="semantic, compact, or animation",
    ),
    tight: bool = typer.Option(
        False,
        "--tight",
        help="crop the viewBox to model ink bounds",
    ),
    padding: float = typer.Option(
        0.0,
        "--padding",
        min=0.0,
        help="extra SVG units around a tight viewBox",
    ),
) -> None:
    """Write the standalone SVG, verifying it is raster- and script-free."""
    if profile not in PROFILES:
        raise typer.BadParameter(f"profile must be one of {', '.join(PROFILES)}")
    if padding and not tight:
        raise typer.BadParameter("--padding requires --tight")
    proj = load_project(project)
    view_box = tight_view_box(proj, padding) if tight else None
    svg = generate_svg(proj, profile=profile, view_box=view_box)
    import xml.etree.ElementTree as ET

    root = ET.fromstring(svg)
    bad = [
        el.tag
        for el in root.iter()
        if el.tag.split("}")[-1] in ("image", "script", "foreignObject")
    ]
    if bad:
        raise typer.Exit(f"export blocked: contains {bad}")
    external = [
        value
        for element in root.iter()
        for key, value in element.attrib.items()
        if key.endswith("href") and not value.startswith("#")
    ]
    if external:
        raise typer.Exit(f"export blocked: contains external references {external}")
    output.write_text(svg)
    crop = f", viewBox={view_box}" if view_box else ""
    typer.echo(f"wrote {output} ({len(svg)} bytes, profile={profile}{crop})")


if __name__ == "__main__":
    app()
