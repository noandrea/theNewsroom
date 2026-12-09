"""Generate a 1200x630 OpenGraph / X social preview card (`og-card.png`)."""

from __future__ import annotations

from datetime import date
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

WIDTH = 1200
HEIGHT = 630

BG = "#0b0e14"
CARD = "#121722"
CARD_2 = "#192030"
BORDER = "#242e42"
TEXT = "#eef2f8"
MUTED = "#93a1b8"
FAINT = "#64748b"
ACCENT = "#38bdf8"
UP = "#34d399"
AMBER = "#fb923c"

BAR_COLORS = [
    "#c084fc",  # violet
    "#38bdf8",  # sky
    "#34d399",  # emerald
    "#facc15",  # yellow
    "#fb923c",  # amber
]

SANS_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSans.ttf",
]
SANS_BOLD_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf",
]
SERIF_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSerifBold.ttf",
]
MONO_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf",
]


def _load_font(candidates: list[str], size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for path in candidates:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size=size)
            except OSError:
                continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _format_ref_date(day_str: str) -> str:
    try:
        d = date.fromisoformat(day_str)
        return d.strftime("%b %d, %Y").upper()
    except ValueError:
        return day_str


def generate_og_card(summary: dict, output_path: Path | str) -> Path:
    """Render a crisp 1200x630 PNG preview card showing Top 5 Spotlight countries."""
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)

    img = Image.new("RGB", (WIDTH, HEIGHT), BG)
    draw = ImageDraw.Draw(img)

    # Outer editorial container
    draw.rounded_rectangle([(28, 28), (WIDTH - 28, HEIGHT - 28)], radius=22, fill=CARD, outline=BORDER, width=2)

    f_brand = _load_font(SERIF_CANDIDATES, 40)
    f_sub = _load_font(SANS_CANDIDATES, 19)
    f_kicker = _load_font(SANS_BOLD_CANDIDATES, 15)
    f_name = _load_font(SANS_BOLD_CANDIDATES, 24)
    f_topics = _load_font(SANS_CANDIDATES, 16)
    f_mono = _load_font(MONO_CANDIDATES, 20)
    f_mono_sm = _load_font(MONO_CANDIDATES, 15)
    f_footer = _load_font(SANS_BOLD_CANDIDATES, 17)

    # Header: brand dot + masthead
    draw.ellipse([(66, 70), (88, 92)], fill=ACCENT)
    draw.text((104, 56), "The Newsroom", fill=TEXT, font=f_brand)
    draw.text((104, 104), "Which country is in the global spotlight", fill=MUTED, font=f_sub)

    # Header right: date pill + stats
    ref_label = _format_ref_date(summary.get("reference_day", ""))
    stats = summary.get("stats") or {}
    meta_text = f"{stats.get('active_publishers', 0)} PUBLISHERS  ·  {stats.get('countries_covered', 0)} COUNTRIES"

    pill_w = 190
    pill_x = WIDTH - 64 - pill_w
    draw.rounded_rectangle([(pill_x, 60), (WIDTH - 64, 96)], radius=18, fill=CARD_2, outline=BORDER, width=1)
    ref_bbox = draw.textbbox((0, 0), ref_label, font=f_mono_sm)
    ref_w = ref_bbox[2] - ref_bbox[0]
    draw.text((pill_x + (pill_w - ref_w) // 2, 69), ref_label, fill=ACCENT, font=f_mono_sm)

    meta_bbox = draw.textbbox((0, 0), meta_text, font=f_kicker)
    meta_w = meta_bbox[2] - meta_bbox[0]
    draw.text((WIDTH - 64 - meta_w, 108), meta_text, fill=FAINT, font=f_kicker)

    # Divider
    draw.line([(64, 144), (WIDTH - 64, 144)], fill=BORDER, width=1)

    # Section kicker
    draw.text((64, 162), "GLOBAL SPOTLIGHT · TOP 5 (7-DAY SCORE)", fill=FAINT, font=f_kicker)

    # Top 5 Rainbow rows
    rankings = (summary.get("rankings") or {}).get("7d") or []
    top5 = rankings[:5]
    max_score = max((r.get("score", 0) for r in top5), default=1.0) or 1.0

    row_y = 196
    row_h = 62
    row_gap = 10
    row_left = 64
    row_right = WIDTH - 64
    bar_x0 = 460
    bar_max_w = 450

    for idx, item in enumerate(top5):
        y0 = row_y + idx * (row_h + row_gap)
        y1 = y0 + row_h
        color = BAR_COLORS[idx % len(BAR_COLORS)]

        # Row background
        draw.rounded_rectangle([(row_left, y0), (row_right, y1)], radius=12, fill=CARD_2)
        # Left color accent bar
        draw.rounded_rectangle([(row_left, y0), (row_left + 7, y1)], radius=4, fill=color)

        # Rank & country name
        draw.text((row_left + 22, y0 + 18), f"#{item['rank']}", fill=FAINT, font=f_mono)
        name = item.get("name", item.get("iso3", ""))
        if len(name) > 20:
            name = name[:19] + "…"
        draw.text((row_left + 72, y0 + 9), name, fill=TEXT, font=f_name)

        # Topics line under country name
        topics = item.get("topics") or []
        sub_line = " · ".join(topics[:3]) if topics else f"{item.get('publishers', 0)} publishers"
        if len(sub_line) > 36:
            sub_line = sub_line[:35] + "…"
        draw.text((row_left + 72, y0 + 38), sub_line, fill=MUTED, font=f_topics)

        # Proportional spectrum bar
        track_y0 = y0 + 23
        track_y1 = y0 + 39
        draw.rounded_rectangle([(bar_x0, track_y0), (bar_x0 + bar_max_w, track_y1)], radius=8, fill="#0f1522")
        fill_w = max(18, int((item.get("score", 0) / max_score) * bar_max_w))
        draw.rounded_rectangle([(bar_x0, track_y0), (bar_x0 + fill_w, track_y1)], radius=8, fill=color)

        # Score & Share %
        score_str = f"{item.get('score', 0):.1f}"
        share_str = f"{item.get('share_pct', 0):.1f}%"
        s_bbox = draw.textbbox((0, 0), score_str, font=f_mono)
        sh_bbox = draw.textbbox((0, 0), share_str, font=f_mono_sm)
        draw.text((row_right - 102 - (s_bbox[2] - s_bbox[0]), y0 + 18), score_str, fill=TEXT, font=f_mono)
        draw.text((row_right - 20 - (sh_bbox[2] - sh_bbox[0]), y0 + 22), share_str, fill=MUTED, font=f_mono_sm)

    # Bottom footer callouts (Surge + Blindspot + Domain)
    footer_y = HEIGHT - 68
    briefing = summary.get("briefing") or {}
    x_cursor = 64

    surge = briefing.get("biggest_surge")
    if surge:
        surge_txt = f"▲ Surge: {surge['name']} ({surge['metric_label']})"
        draw.text((x_cursor, footer_y), surge_txt, fill=UP, font=f_footer)
        sb = draw.textbbox((0, 0), surge_txt, font=f_footer)
        x_cursor += (sb[2] - sb[0]) + 32

    blind = briefing.get("blindspot")
    if blind and x_cursor < 740:
        blind_txt = f"● Blindspot: {blind['name']}"
        draw.text((x_cursor, footer_y), blind_txt, fill=AMBER, font=f_footer)

    domain_txt = "thenewsroom.world"
    db_box = draw.textbbox((0, 0), domain_txt, font=f_mono)
    draw.text((WIDTH - 64 - (db_box[2] - db_box[0]), footer_y - 2), domain_txt, fill=ACCENT, font=f_mono)

    img.save(out, format="PNG", optimize=True)
    return out
