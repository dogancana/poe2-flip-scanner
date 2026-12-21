#!/usr/bin/env python3
"""
POC: OCR reader for the PoE2 Currency Exchange panel.

Scope note: this reads STATIC screenshot files you pass it on the command
line. It does not touch the live game, does not poll anything, and does
not run continuously - that's a deliberate line (see docs/SPEC.md §7:
"No game automation... no macros, screen readers, or game-client
automation"). Wiring this into a loop that screenshots the live client
automatically would cross back into that guardrail.

Usage:
    .venv/bin/python3 scripts/ocr/read_offers.py <screenshot1.jpg> [more.jpg ...]

Requires: tesseract (`brew install tesseract`), and the pip packages in
scripts/ocr/requirements.txt (pytesseract, pillow, opencv-python-headless).

Accuracy: first pass, not production-grade (see README). Treat output as
a draft to sanity-check against the screenshot, not ground truth.

Two-stage approach:
  1. Locate - OCR the whole panel once (robust to window position and
     row count) and keep any text line that *contains* a "<num> : <num>"
     shape, even mixed with noise. This finds WHERE the real rows are.
  2. Refine - the small "Ratio"/"Stock" header labels are easily lost in
     the painted background, so direction (Available vs Competing) is
     NOT inferred from header text or from which side of the ratio is 1
     (that varies - some screenshots show "X:1" on BOTH tables). Instead
     it uses the one thing that's visually reliable: Available Trades is
     always the first contiguous block of rows, Competing Trades the
     second - split at the largest vertical gap between rows.
     Each located row is then re-cropped tightly (ratio/stock columns
     separately) and re-OCR'd at higher zoom for cleaner digits.
"""
import json
import re
import statistics
import sys
from collections import defaultdict

import cv2
import pytesseract
from pytesseract import Output

ANCHOR_TEXT = "exchange"

# Generous panel crop relative to the "EXCHANGE" title word, calibrated
# against 1600x900 screenshots of the Currency Exchange window. Padded
# well beyond the measured panel bounds since the window can be dragged
# to different positions by the player.
PANEL_OFFSET = dict(left=-330, top=-20, right=160, bottom=480)

PASS1_SCALE = 3
PASS2_SCALE = 3  # additional zoom applied on top of PASS1 for the per-row re-OCR

# Fractions of panel width where the Ratio column ends and the Stock
# column begins/ends - measured empirically, stable across screenshots
# because PANEL_OFFSET always produces the same crop width.
RATIO_COL_FRAC = (0.40, 0.72)
STOCK_COL_FRAC = (0.72, 0.86)

RATIO_SEARCH_RE = re.compile(r"(\d{1,3}(?:[.,]\d{1,2})?)\s*[:;]\s*(\d{1,3}(?:[.,]\d{1,2})?)")
DIGITS_RE = re.compile(r"\d+")


def find_anchor(gray_full):
    data = pytesseract.image_to_data(gray_full, config="--psm 6", output_type=Output.DICT)
    for i, t in enumerate(data["text"]):
        if t.strip().lower() == ANCHOR_TEXT:
            return data["left"][i], data["top"][i]
    return None


def crop_panel(img, anchor_x, anchor_y):
    h, w = img.shape[:2]
    x1 = max(0, anchor_x + PANEL_OFFSET["left"])
    y1 = max(0, anchor_y + PANEL_OFFSET["top"])
    x2 = min(w, anchor_x + PANEL_OFFSET["right"])
    y2 = min(h, anchor_y + PANEL_OFFSET["bottom"])
    return img[y1:y2, x1:x2]


def upscale_gray(bgr_crop, scale):
    big = cv2.resize(
        bgr_crop,
        (bgr_crop.shape[1] * scale, bgr_crop.shape[0] * scale),
        interpolation=cv2.INTER_CUBIC,
    )
    return cv2.cvtColor(big, cv2.COLOR_BGR2GRAY)


def group_words_into_lines(data):
    """Groups OCR word boxes by Tesseract's own (block, par, line) ids."""
    lines = defaultdict(list)
    for i, text in enumerate(data["text"]):
        t = text.strip()
        if not t:
            continue
        key = (data["block_num"][i], data["par_num"][i], data["line_num"][i])
        lines[key].append(
            {
                "text": t,
                "left": data["left"][i],
                "top": data["top"][i],
                "width": data["width"][i],
                "height": data["height"][i],
            }
        )
    return list(lines.values())


def locate_candidate_rows(gray_panel):
    """Pass 1: find lines whose ratio-side text contains a "N:M" shape
    anywhere in it, and return their pixel bounding boxes."""
    panel_w = gray_panel.shape[1]
    ratio_x_max = panel_w * RATIO_COL_FRAC[1]

    data = pytesseract.image_to_data(gray_panel, config="--psm 6", output_type=Output.DICT)
    candidates = []
    for words in group_words_into_lines(data):
        ratio_words = [w for w in words if w["left"] < ratio_x_max]
        if not ratio_words:
            continue
        ratio_words.sort(key=lambda w: w["left"])
        joined = "".join(w["text"] for w in ratio_words)
        if not RATIO_SEARCH_RE.search(joined):
            continue
        top = min(w["top"] for w in words)
        bottom = max(w["top"] + w["height"] for w in words)
        candidates.append({"top": top, "bottom": bottom})
    candidates.sort(key=lambda r: r["top"])
    return candidates


def refine_row(gray_panel, row_box, scale):
    """Pass 2: re-crop this row's ratio/stock columns tightly and re-OCR
    each at higher zoom for cleaner digits."""
    panel_w = gray_panel.shape[1]
    ratio_x0 = int(panel_w * RATIO_COL_FRAC[0])
    ratio_x1 = int(panel_w * RATIO_COL_FRAC[1])
    stock_x0 = int(panel_w * STOCK_COL_FRAC[0])
    stock_x1 = int(panel_w * STOCK_COL_FRAC[1])

    pad = max(2, int(0.25 * (row_box["bottom"] - row_box["top"])))
    y0 = max(0, row_box["top"] - pad)
    y1 = min(gray_panel.shape[0], row_box["bottom"] + pad)

    ratio_crop = gray_panel[y0:y1, ratio_x0:ratio_x1]
    stock_crop = gray_panel[y0:y1, stock_x0:stock_x1]
    if ratio_crop.size == 0 or stock_crop.size == 0:
        return None

    ratio_crop = cv2.resize(ratio_crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    stock_crop = cv2.resize(stock_crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)

    ratio_text = pytesseract.image_to_string(
        ratio_crop, config="--psm 7 -c tessedit_char_whitelist=0123456789:.<>, "
    ).strip()
    stock_text = pytesseract.image_to_string(
        stock_crop, config="--psm 7 -c tessedit_char_whitelist=0123456789"
    ).strip()

    m = RATIO_SEARCH_RE.search(ratio_text.replace(" ", ""))
    if not m:
        return None
    dm = DIGITS_RE.search(stock_text)

    return {
        "ratio_raw_ocr": ratio_text,
        "ratio_left": float(m.group(1).replace(",", ".")),
        "ratio_right": float(m.group(2).replace(",", ".")),
        "stock": int(dm.group()) if dm else None,
        "top": row_box["top"],
    }


def split_by_largest_gap(rows):
    """Available Trades rows always come before Competing Trades rows.
    Split at the largest vertical gap, but only if that gap is clearly
    bigger than normal row spacing - otherwise we can't tell the two
    tables apart and shouldn't guess."""
    if len(rows) < 2:
        return rows, []  # not enough rows to find a boundary; caller marks these unclassified

    gaps = [rows[i + 1]["top"] - rows[i]["top"] for i in range(len(rows) - 1)]
    median_gap = statistics.median(gaps)
    max_gap = max(gaps)
    max_idx = gaps.index(max_gap)
    if median_gap <= 0 or max_gap < 2.0 * median_gap:
        return rows, []  # no clear section break found
    return rows[: max_idx + 1], rows[max_idx + 1 :]


def read_offers(image_path):
    img = cv2.imread(image_path)
    if img is None:
        return {"source_image": image_path, "error": "could not load image"}

    gray_full = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    anchor = find_anchor(gray_full)
    if anchor is None:
        return {
            "source_image": image_path,
            "error": 'anchor word "EXCHANGE" not found - is this a Currency Exchange screenshot?',
        }

    panel_bgr = crop_panel(img, *anchor)
    gray_panel = upscale_gray(panel_bgr, PASS1_SCALE)

    candidates = locate_candidate_rows(gray_panel)
    refined = [refine_row(gray_panel, c, PASS2_SCALE) for c in candidates]
    refined = [r for r in refined if r is not None]

    available, competing = split_by_largest_gap(refined)
    for group in (available, competing):
        for r in group:
            del r["top"]

    result = {
        "source_image": image_path,
        "panel_anchor": {"x": anchor[0], "y": anchor[1]},
        "available_trades": available,
        "competing_trades": competing,
    }
    if not competing and len(refined) >= 1 and available is refined:
        result["note"] = "could not confidently split Available vs Competing Trades; rows shown under available_trades are unclassified"
    return result


def main():
    if len(sys.argv) < 2:
        print("usage: read_offers.py <screenshot1> [screenshot2 ...]", file=sys.stderr)
        sys.exit(1)
    results = [read_offers(p) for p in sys.argv[1:]]
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
