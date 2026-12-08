"""Local AI dialogue cleanup with pixel-level compositing."""
from dataclasses import dataclass, replace
from functools import lru_cache
from itertools import combinations
from threading import Lock

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

from .cancellation import check_cancelled
from .install_models import ASSETS, WEIGHTS
from .koma.bubbles import BubbleSegmenter
from .koma.contours import BBox, _has_enclosed_boundary, extract_bubble_mask_in_crop, find_enclosed_bubble_around_text

# Bound model memory and CPU usage when several requests reach the service together.
inference_lock = Lock()


@dataclass(frozen=True)
class Detection:
    box: BBox
    label: int
    score: float


@dataclass
class Bubble:
    box: BBox
    allowed: np.ndarray
    text: list[BBox]
    kind: str = "bubble"
    linked_bounds: BBox | None = None


def available():
    return all((WEIGHTS / (name + ".onnx")).is_file() for name in ASSETS)


@lru_cache(maxsize=4)
def session(name):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    return ort.InferenceSession(
        str(WEIGHTS / (name + ".onnx")), sess_options=options,
        providers=["CPUExecutionProvider"]
    )


def ellipse(size):
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (size, size))


def window(box):
    x1, y1, x2, y2 = box
    return np.s_[y1:y2, x1:x2]


def area(box):
    x1, y1, x2, y2 = box
    return max(0, x2 - x1) * max(0, y2 - y1)


def intersection(a, b):
    return max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])


def pad(box, amount, shape):
    h, w = shape[:2]
    return max(0, box[0] - amount), max(0, box[1] - amount), min(w, box[2] + amount), min(h, box[3] + amount)


def local(box, origin):
    return tuple(value - origin[i % 2] for i, value in enumerate(box))


def layout(rgb):
    """Koma Split Detector CPU block model, retaining the free-text class."""
    model = session("layout")
    im = Image.fromarray(rgb)
    resized = im.resize((640, 640), Image.Resampling.BILINEAR)
    image = (np.asarray(resized, dtype=np.float32) / 255).transpose(2, 0, 1)[None]
    labels, boxes, scores = model.run(None, {
        "images": image, "orig_target_sizes": np.array([im.size], dtype=np.int64)
    })
    results = []
    for label, coordinates, score in zip(labels[0], boxes[0], scores[0]):
        if score < {0: .50, 1: .39, 2: .26}.get(int(label), 1):
            continue
        box = intersection(tuple(int(round(v)) for v in coordinates), (0, 0, *im.size))
        if area(box) > 24:
            results.append(Detection(box, int(label), float(score)))
    return results


def row_starts(height, width):
    if height <= max(1800, width * 2):
        return [0], height
    tile = min(height, max(1024, int(width * 1.5)))
    starts = list(range(0, height - tile + 1, int(tile * .72)))
    if starts[-1] != height - tile:
        starts.append(height - tile)
    return starts, tile


def overlap(a, b):
    common = area(intersection(a, b))
    return common / max(1, min(area(a), area(b)))


def text_coverage(box, bubble_box, mask):
    overlap_box = intersection(box, bubble_box)
    if not area(overlap_box):
        return 0
    return np.count_nonzero(mask[window(local(overlap_box, bubble_box))]) / area(box)


def safe_mask(box, shape_mask, exclusions, shape):
    # Inset the model contour and keep detected free text protected across all tools.
    mask = cv2.erode(shape_mask, ellipse(7), borderType=cv2.BORDER_CONSTANT, borderValue=0)
    for blocked in exclusions:
        hit = intersection(box, pad(blocked, 7, shape))
        if area(hit):
            mask[window(local(hit, box))] = 0
    return mask


def rectangular_caption(mask):
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return False
    contour = max(contours, key=cv2.contourArea)
    x, y, w, h = cv2.boundingRect(contour)
    if min(w, h) < 16 or cv2.contourArea(contour) < .89 * w * h:
        return False
    polygon = cv2.approxPolyDP(contour, .022 * cv2.arcLength(contour, True), True)
    if len(polygon) != 4:
        return False
    dx, dy = max(2, int(w * .14)), max(2, int(h * .14))
    return all(
        np.count_nonzero(mask[i:i+dy, j:j+dx]) >= .65 * dx * dy
        for i in (y, y + h - dy) for j in (x, x + w - dx)
    )


def split_overlapping_outline(mask):
    """Cut a shared contour between opposing notches of two rounded lobes."""
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    contour = max(contours, key=cv2.contourArea)
    _, _, w, h = cv2.boundingRect(contour)
    scale = min(w, h)
    if scale < 40:
        return None
    polygon = cv2.approxPolyDP(contour, .008 * cv2.arcLength(contour, True), True)
    hull = cv2.convexHull(polygon, returnPoints=False)
    if len(polygon) < 5 or len(hull) < 4:
        return None
    try:
        defects = cv2.convexityDefects(polygon, hull)
    except cv2.error:
        return None
    if defects is None:
        return None
    notches = [(depth, polygon[point, 0]) for _, _, point, depth in defects[:, 0]
               if depth / 256 >= max(5, scale * .055)]
    notches.sort(key=lambda notch: -notch[0])
    if len(notches) < 2:
        return None

    yy, xx = np.ogrid[:mask.shape[0], :mask.shape[1]]
    total = np.count_nonzero(mask)
    for (_, start), (_, end) in combinations(notches[:6], 2):
        dx, dy = end - start
        if np.hypot(dx, dy) < scale * .14:
            continue
        points = np.rint(start + np.linspace(.08, .92, 21)[:, None] * (end - start)).astype(int)
        if np.count_nonzero(mask[points[:, 1], points[:, 0]]) < 20:
            continue
        side = (xx - start[0]) * dy >= (yy - start[1]) * dx
        parts = [np.where(half, mask, 0).astype(np.uint8) for half in (side, ~side)]
        for part in parts:
            pixels = np.count_nonzero(part)
            if pixels < total * .22:
                break
            contours, _ = cv2.findContours(part, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            main = max(contours, key=cv2.contourArea)
            filled = cv2.contourArea(main)
            hull_area = cv2.contourArea(cv2.convexHull(main))
            _, _, part_w, part_h = cv2.boundingRect(main)
            if filled < pixels * .90 or filled < hull_area * .90 or filled > part_w * part_h * .90:
                break
        else:
            return parts
    return None


def linked_outlines(rgb):
    """Recover enclosed double lobes, including empty balloons missed by the models."""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    height, width = gray.shape
    _, labels, stats, _ = cv2.connectedComponentsWithStats((gray >= 192).astype(np.uint8), connectivity=4)
    for label, (x, y, w, h, pixels) in enumerate(stats[1:], 1):
        if (min(w, h) < 40 or pixels < max(800, w * h * .35) or pixels > width * height * .70
                or x < 2 or y < 2 or x + w > width - 2 or y + h > height - 2):
            continue
        box = (int(x) - 2, int(y) - 2, int(x + w) + 2, int(y + h) + 2)
        component = (labels[window(box)] == label).astype(np.uint8) * 255
        contours, _ = cv2.findContours(component, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        mask = np.zeros_like(component)
        cv2.drawContours(mask, [max(contours, key=cv2.contourArea)], -1, 255, cv2.FILLED)
        parts = split_overlapping_outline(mask)
        if not parts:
            continue
        ring = (cv2.dilate(mask, ellipse(5)) > 0) & (mask == 0)
        if np.count_nonzero((gray[window(box)] <= 135) & ring) < np.count_nonzero(ring) * .38:
            continue
        yield box, mask, parts


def coverage_by_outline(box, mask, outline_box, outline):
    hit = intersection(box, outline_box)
    if not area(hit):
        return 0
    own = mask[window(local(hit, box))]
    other = outline[window(local(hit, outline_box))]
    return np.count_nonzero(own & other) / max(1, np.count_nonzero(mask))


def dialogue_background(rgb, box, mask, words):
    """Reject textured artwork and empty candidates with a dark or colorful interior."""
    interior = cv2.erode(mask, ellipse(5), borderType=cv2.BORDER_CONSTANT, borderValue=0) > 0
    if not np.any(interior):
        return False
    background = interior.copy()
    for word in words:
        hit = intersection(box, pad(word, 3, rgb.shape))
        if area(hit):
            background[window(local(hit, box))] = False
    if np.count_nonzero(background) < np.count_nonzero(interior) * .20:
        background = interior
    pixels = rgb[window(box)][background].astype(np.int16)
    if len(pixels) < 32:
        return False
    if not words:
        light_neutral = (pixels.min(axis=1) >= 205) & (np.ptp(pixels, axis=1) <= 24)
        return np.mean(light_neutral) >= .90
    color = np.median(pixels, axis=0)
    return np.mean(np.max(np.abs(pixels - color), axis=1) <= 30) >= .72


def verified_model_outline(rgb, box, mask):
    bounds = pad(box, 8, rgb.shape)
    x, y, right, bottom = bounds
    padded = np.zeros((bottom - y, right - x), dtype=np.uint8)
    padded[window(local(box, bounds))] = mask
    return _has_enclosed_boundary(rgb[window(bounds)], padded, min_edge_support=.45)


def detect_dialogue(rgb, exclusions_out=None, progress=None):
    segmenter = BubbleSegmenter(session("bubble"))
    detections = []
    segmented = []
    outlined = []
    starts, tile = row_starts(*rgb.shape[:2])
    tile_work = len(starts) * 3
    for index, top in enumerate(starts):
        check_cancelled()
        crop = rgb[top:top+tile]
        for d in layout(crop):
            detections.append(Detection(local(d.box, (0, -top)), d.label, d.score))
        if progress:
            progress(.85 * (index * 3 + 1) / tile_work)
        check_cancelled()
        for bubble in segmenter.segment(crop):
            segmented.append((local(bubble.bbox, (0, -top)), bubble.score, bubble.mask_crop))
        if progress:
            progress(.85 * (index * 3 + 2) / tile_work)
        for box, mask, parts in linked_outlines(crop):
            page_box = local(box, (0, -top))
            if not any(overlap(page_box, old_box) > .80 for old_box, _, _ in outlined):
                outlined.append((page_box, mask, parts))
        if progress:
            progress(.85 * (index * 3 + 3) / tile_work)

    exclusions = [d.box for d in detections if d.label == 2]
    if exclusions_out is not None:
        exclusions_out.extend(exclusions)
    dialogue = []
    for candidate in sorted((d for d in detections if d.label == 1), key=lambda d: -d.score):
        box = candidate.box
        if any(area(intersection(box, other)) / area(box) > .20 for other in exclusions):
            continue
        if not any(overlap(box, other) > .82 for other in dialogue):
            dialogue.append(box)

    bubbles = []
    confirmed_outlines = []
    for box, mask, parts in outlined:
        words = [word for word in dialogue if text_coverage(word, box, mask) > .68]
        if not dialogue_background(rgb, box, mask, words):
            continue
        confirmed_outlines.append((box, mask))
        allowed = safe_mask(box, mask, exclusions, rgb.shape)
        for part in parts:
            piece = allowed & part
            x, y, w, h = cv2.boundingRect(piece)
            if min(w, h) < 12:
                continue
            piece_box = (box[0] + x, box[1] + y, box[0] + x + w, box[1] + y + h)
            piece = piece[y:y+h, x:x+w].copy()
            inside = [word for word in dialogue if text_coverage(word, piece_box, piece) > .68]
            bubbles.append(Bubble(piece_box, piece, inside, linked_bounds=box))

    for box, _, mask in sorted(segmented, key=lambda item: -item[1]):
        if (any(coverage_by_outline(box, mask, bounds, shape) > .68 for bounds, shape in confirmed_outlines)
                or any(prior.linked_bounds is None and overlap(box, prior.box) > .72 for prior in bubbles)):
            continue
        inside = [word for word in dialogue if text_coverage(word, box, mask) > .78]
        if not inside:
            continue
        # Koma's contour extractor anchors the neural outline to a real image boundary.
        refined = extract_bubble_mask_in_crop(rgb[window(box)],
                                             seed_boxes=tuple(local(word, box) for word in inside))
        if refined is not None:
            tightened = mask & refined
            shared = np.count_nonzero(tightened)
            if (shared >= .88 * max(np.count_nonzero(refined), np.count_nonzero(mask))
                    and all(text_coverage(word, box, tightened) >= .96 for word in inside)):
                mask = tightened
        if not dialogue_background(rgb, box, mask, inside) or not verified_model_outline(rgb, box, mask):
            continue
        allowed = safe_mask(box, mask, exclusions, rgb.shape)
        if np.count_nonzero(allowed):
            bubbles.append(Bubble(box, allowed, inside, "narration" if rectangular_caption(mask) else "bubble"))

    for word in dialogue:
        if any(word in bubble.text for bubble in bubbles):
            continue
        # For missed YOLO instances, require both a layout balloon and a closed contour.
        if not any(d.label == 0 and area(intersection(word, d.box)) > .85 * area(word) for d in detections):
            continue
        enclosed = find_enclosed_bubble_around_text(rgb, word)
        if enclosed is None:
            continue
        box, mask = enclosed
        caption = rectangular_caption(mask)
        if (not caption and np.count_nonzero(mask) > .93 * area(box)) or text_coverage(word, box, mask) < .80:
            continue
        if any(overlap(box, prior.box) > .72 for prior in bubbles):
            continue
        inside = [item for item in dialogue if text_coverage(item, box, mask) > .78]
        if not dialogue_background(rgb, box, mask, inside):
            continue
        allowed = safe_mask(box, mask, exclusions, rgb.shape)
        if np.count_nonzero(allowed):
            bubbles.append(Bubble(box, allowed, inside, "narration" if caption else "bubble"))

    # The layout model can label framed captions as free text. Require a
    # tight, closed rectangular container before allowing automatic cleanup.
    for word in sorted(set(exclusions), key=area, reverse=True):
        check_cancelled()
        if any(text_coverage(word, bubble.box, bubble.allowed) > .75 for bubble in bubbles):
            continue
        enclosed = find_enclosed_bubble_around_text(rgb, word)
        if enclosed is None:
            continue
        box, mask = enclosed
        if (area(box) > 8 * area(word) or not rectangular_caption(mask)
                or text_coverage(word, box, mask) < .95
                or any(overlap(box, prior.box) > .72 for prior in bubbles)):
            continue
        inside = [item for item in exclusions if text_coverage(item, box, mask) >= .95]
        if not dialogue_background(rgb, box, mask, inside):
            continue
        others = [item for item in exclusions if item not in inside]
        allowed = safe_mask(box, mask, others, rgb.shape)
        if np.count_nonzero(allowed):
            bubbles.append(Bubble(box, allowed, inside, "narration"))
    if progress:
        progress(1)
    return bubbles


def glyph_mask(rgb, *, threshold=.42, grow=5):
    """Koma Comic Text Mask adapter, retaining the model's native uint8 input."""
    check_cancelled()
    h, w = rgb.shape[:2]
    scale = 384 / max(h, w)
    rw, rh = max(1, round(w * scale)), max(1, round(h * scale))
    crop = cv2.resize(rgb, (rw, rh), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)
    tensor = np.zeros((1, 3, 384, 384), dtype=np.uint8)
    tensor[0, :, :rh, :rw] = crop.transpose(2, 0, 1)
    [result] = session("glyphs").run(["prob"], {"image": tensor})
    probs = cv2.resize(result[0, 0, :rh, :rw], (w, h), interpolation=cv2.INTER_LINEAR)
    return cv2.dilate((probs >= threshold).astype(np.uint8) * 255, ellipse(grow))


def text_stencil(rgb, bubble, text_boxes):
    stencil = np.zeros_like(bubble.allowed)
    for text in text_boxes:
        context = intersection(bubble.box, pad(text, 12, rgb.shape))
        if not area(context):
            continue
        crop_mask = glyph_mask(rgb[window(context)])
        stencil[window(local(context, bubble.box))] |= crop_mask
    return stencil & bubble.allowed


def lama_inpaint(rgb, mask):
    """Koma LaMa FP32 contract: normalized RGB, binary mask and byte-range RGB output."""
    ys, xs = np.nonzero(mask)
    context = pad((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1), 55, rgb.shape)
    image = rgb[window(context)]
    local_mask = mask[window(context)]
    h, w = local_mask.shape
    resized = cv2.resize(image, (512, 512), interpolation=cv2.INTER_LINEAR)
    coverage = cv2.resize(local_mask, (512, 512), interpolation=cv2.INTER_AREA)
    image_tensor = (resized.astype(np.float32) / 255).transpose(2, 0, 1)[None]
    mask_tensor = (coverage > 0).astype(np.float32)[None, None]
    check_cancelled()
    [predicted] = session("lama").run(["output"], {"image": image_tensor, "mask": mask_tensor})
    result = np.clip(predicted[0].transpose(1, 2, 0), 0, 255).astype(np.uint8)
    restored = cv2.resize(result, (w, h), interpolation=cv2.INTER_LINEAR)
    image[local_mask > 0] = restored[local_mask > 0]


def reconstruct(rgb, mask, allowed):
    if not np.any(mask):
        return False
    ring = (cv2.dilate(mask, ellipse(19)) > 0) & (mask == 0) & (allowed > 0)
    pixels = rgb[ring]
    if len(pixels) > 12:
        lo, hi = np.percentile(pixels, [12, 88], axis=0)
        exact_background = np.median(pixels, axis=0).astype(np.uint8)
        if np.max(hi - lo) <= 3:
            # Leave already-clean flat pixels alone, including near brush edges.
            changed = bool(np.any(rgb[mask > 0] != exact_background))
            rgb[mask > 0] = exact_background
            return changed
    lama_inpaint(rgb, mask)
    return True


def flat_bubble_ink(rgb, allowed):
    """Recover isolated dark lettering inside a confidently flat, light balloon."""
    usable = allowed > 0
    foreground = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    light = usable & (foreground >= 236)
    if np.count_nonzero(light) < max(50, .78 * np.count_nonzero(usable)):
        return None, None
    background = np.median(rgb[light], axis=0).astype(np.uint8)
    if int(background.max()) - int(background.min()) > 18:
        return None, None

    # Label before clipping so an outline connected to a glyph cannot be erased.
    dark = (foreground < int(background.min()) - 28).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(dark, 8)
    if count < 2:
        return None, None
    inset = cv2.erode(allowed, ellipse(5), borderType=cv2.BORDER_CONSTANT, borderValue=0)
    colorful = np.ptp(rgb, axis=2) > 40
    forbidden = np.unique(labels[(inset == 0) | colorful])
    max_area = max(16, int(np.count_nonzero(usable) * .026))
    max_height = max(12, round(rgb.shape[0] * .34))
    max_width = max(14, round(rgb.shape[1] * .42))
    candidates = np.flatnonzero(
        (stats[:, cv2.CC_STAT_AREA] >= 3) & (stats[:, cv2.CC_STAT_AREA] <= max_area)
        & (stats[:, cv2.CC_STAT_HEIGHT] <= max_height) & (stats[:, cv2.CC_STAT_WIDTH] <= max_width)
    )
    candidates = candidates[(candidates > 0) & ~np.isin(candidates, forbidden)]
    if not len(candidates):
        return None, None
    keep = np.zeros(count, dtype=np.uint8)
    keep[candidates] = 255
    ink = cv2.dilate(keep[labels], ellipse(5)) & allowed
    return ink > 0, background


def bubble_text_box(bubble, focus=None, neighbors=(), *, center_hint=None):
    """Find a centered text rectangle that stays inside the balloon's interior."""
    mask = bubble.allowed.copy()
    origin_x, origin_y = bubble.box[:2]
    h, w = mask.shape
    if focus is not None:
        fx, fy = focus[0] - origin_x, focus[1] - origin_y
        yy, xx = np.ogrid[:h, :w]
        own = (xx - fx)**2 + (yy - fy)**2
        for nx, ny in neighbors:
            nx, ny = nx - origin_x, ny - origin_y
            if 0 <= nx < w and 0 <= ny < h and mask[int(ny), int(nx)] and (nx, ny) != (fx, fy):
                mask[(xx - nx)**2 + (yy - ny)**2 < own] = 0

    distance = cv2.distanceTransform(cv2.copyMakeBorder(mask, 1, 1, 1, 1, cv2.BORDER_CONSTANT), cv2.DIST_L2, 5)[1:-1, 1:-1]
    peak = float(distance.max())
    if peak < 3:
        return None
    ys, xs = np.nonzero(distance >= max(2, peak * .38))
    center_x, center_y = int(round(xs.mean())), int(round(ys.mean()))
    if distance[center_y, center_x] < peak * .38:
        index = np.argmin((xs - center_x)**2 + (ys - center_y)**2)
        center_x, center_y = int(xs[index]), int(ys[index])

    if center_hint is not None:
        hx, hy = local(center_hint, bubble.box)
        if 0 <= hx < w and 0 <= hy < h and distance[hy, hx] >= max(4, peak * .55):
            center_x, center_y = hx, hy

    _, _, visible_w, visible_h = cv2.boundingRect(mask)
    half_w = max(2, round(visible_w * .37))
    half_h = max(2, round(visible_h * .34))
    integral = cv2.integral((mask > 0).astype(np.uint8))

    def rectangle(scale):
        dx, dy = max(2, int(half_w * scale)), max(2, int(half_h * scale))
        return center_x - dx, center_y - dy, center_x + dx, center_y + dy

    lo, hi = 0., 1.
    for _ in range(12):
        scale = (lo + hi) / 2
        x1, y1, x2, y2 = rectangle(scale)
        if (0 <= x1 < x2 <= w and 0 <= y1 < y2 <= h
                and integral[y2, x2] - integral[y1, x2] - integral[y2, x1] + integral[y1, x1] == (x2 - x1) * (y2 - y1)):
            lo = scale
        else:
            hi = scale
    x1, y1, x2, y2 = rectangle(lo)
    if lo == 0:
        return None
    return {"x": origin_x + x1, "y": origin_y + y1, "w": x2 - x1, "h": y2 - y1}


def split_linked_bubble(bubble, lettering=None):
    """Find text-bearing lobes on either side of a narrow connecting neck."""
    if bubble.kind != "bubble" or (len(bubble.text) < 2 and lettering is None):
        return [bubble]
    mask = bubble.allowed
    distance = cv2.distanceTransform(
        cv2.copyMakeBorder(mask, 1, 1, 1, 1, cv2.BORDER_CONSTANT), cv2.DIST_L2, 5
    )[1:-1, 1:-1]
    peak = float(distance.max())
    if peak < 8:
        return [bubble]
    ox, oy = bubble.box[:2]
    h, w = mask.shape
    centers = [(int(np.clip((y + bottom) / 2 - oy, 0, h - 1)),
                int(np.clip((x + right) / 2 - ox, 0, w - 1)))
               for x, y, right, bottom in bubble.text]
    minimum_core = np.count_nonzero(mask) * .06
    for level in (.34, .44, .54):
        _, labels, stats, _ = cv2.connectedComponentsWithStats((distance >= peak * level).astype(np.uint8))
        lobes = [label for label in range(1, len(stats))
                 if stats[label, cv2.CC_STAT_AREA] >= minimum_core
                 and distance[labels == label].max() >= peak * .60]
        if len(lobes) != 2:
            continue
        left = cv2.distanceTransform((labels != lobes[0]).astype(np.uint8), cv2.DIST_L2, 5)
        right = cv2.distanceTransform((labels != lobes[1]).astype(np.uint8), cv2.DIST_L2, 5)
        partitions = [left <= right, left > right]
        groups = [[word for word, point in zip(bubble.text, centers) if labels[point] == label]
                  for label in lobes]
        if not all(groups) or sum(map(len, groups)) != len(bubble.text):
            if lettering is None:
                continue
            groups = []
            for partition in partitions:
                ink = (lettering & partition).astype(np.uint8)
                x, y, iw, ih = cv2.boundingRect(ink)
                if np.count_nonzero(ink) >= 20 and min(iw, ih) >= 6:
                    groups.append([(ox + x, oy + y, ox + x + iw, oy + y + ih)])
            if len(groups) != 2:
                continue
        return [replace(bubble, allowed=np.where(partition, mask, 0).astype(np.uint8), text=words)
                for partition, words in zip(partitions, groups)]
    return [bubble]


def has_cut_bubble(rgb, seam):
    """Require a closed light interior and continuous outlines on both sides of a page seam."""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    height, width = gray.shape
    if not 8 <= seam <= height - 8:
        return False
    light = (gray >= 182).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(light)
    for label in np.intersect1d(labels[seam - 1], labels[seam]):
        if not 0 < label < count:
            continue
        x, y, w, h, pixels = stats[label]
        if (x < 3 or y < 3 or x + w > width - 3 or y + h > height - 3
                or w < 20 or h < 20 or w > width * .88 or pixels < w * h * .38
                or not y + .16 * h < seam < y + .84 * h):
            continue
        mask = (labels[y:y+h, x:x+w] == label).astype(np.uint8)
        if rectangular_caption(mask):
            continue
        depth = max(2, min(5, int(h * .08)))
        endpoints = []
        for row in range(seam - depth, seam + depth):
            hits = np.flatnonzero(labels[row] == label)
            if len(hits) < w * .28:
                break
            first, last = hits[[0, -1]]
            radius = max(2, min(5, w // 20))
            if (gray[row, first-radius:first].min(initial=255) > 115
                    or gray[row, last+1:last+radius+1].min(initial=255) > 115):
                break
            endpoints.append((first, last))
        if len(endpoints) == depth * 2 and np.max(np.abs(np.diff(endpoints, axis=0))) <= max(4, w * .07):
            return True
    return False


def clicked_bubble_outlines(rgb, centers):
    """Read a closed contour around each click, even when the detector missed it."""
    (x1, y1), (x2, y2) = centers
    margin = min(900, max(112, round(np.hypot(x2 - x1, y2 - y1) * 1.65 + 64)))
    radius = min(24, max(8, margin // 12))
    for x, y in centers:
        check_cancelled()
        seed = (x - radius, y - radius, x + radius + 1, y + radius + 1)
        seed = pad(seed, 0, rgb.shape)
        enclosed = find_enclosed_bubble_around_text(rgb, seed, min_pad=margin, max_pad=margin)
        if enclosed is None:
            continue
        box, mask = enclosed
        left, top, right, bottom = pad(seed, margin, rgb.shape)
        # A contour cut off by the search window cannot define a safe placement.
        if box[0] <= left or box[1] <= top or box[2] >= right or box[3] >= bottom:
            continue
        yield Bubble(box, safe_mask(box, mask, (), rgb.shape), [])


def bubble_contains(bubble, point):
    x, y = local(point, bubble.box)
    return (0 <= y < bubble.allowed.shape[0] and 0 <= x < bubble.allowed.shape[1]
            and bubble.allowed[y, x] != 0)


def guided_bubble_placements(bubbles, centers):
    """Return two disjoint placements in click order."""
    first, second = centers
    if np.hypot(second[0] - first[0], second[1] - first[1]) < 12:
        return []
    candidates = list(bubbles)
    owners = []
    for point, other in ((first, second), (second, first)):
        chosen = min((bubble for bubble in candidates if bubble_contains(bubble, point)),
                     key=lambda bubble: (bubble_contains(bubble, other), area(bubble.box)), default=None)
        if chosen is None:
            return []
        owners.append(chosen)

    shared = intersection(owners[0].box, owners[1].box)
    if area(shared):
        # Preserve each outline, dividing only pixels claimed by both.
        a, b = [replace(bubble, allowed=bubble.allowed.copy()) for bubble in owners]
        first_mask = a.allowed[window(local(shared, a.box))]
        second_mask = b.allowed[window(local(shared, b.box))]
        overlap_pixels = (first_mask > 0) & (second_mask > 0)
        x1, y1, x2, y2 = shared
        yy, xx = np.ogrid[y1:y2, x1:x2]
        midpoint_x = (first[0] + second[0]) / 2
        midpoint_y = (first[1] + second[1]) / 2
        nearer_first = ((xx - midpoint_x) * (second[0] - first[0])
                        + (yy - midpoint_y) * (second[1] - first[1])) <= 0
        first_mask[overlap_pixels & ~nearer_first] = 0
        second_mask[overlap_pixels & nearer_first] = 0
        owners = [a, b]

    placements = [bubble_text_box(bubble, center_hint=center) for bubble, center in zip(owners, centers)]
    return placements if all(placements) else []


def linked_region_placements(bubbles, selection):
    """Find both detected lobes of the balloon that contains the selected region."""
    groups = {}
    for bubble in bubbles:
        if bubble.linked_bounds is not None:
            groups.setdefault(bubble.linked_bounds, []).append(bubble)
    scored = [(sum(text_coverage(selection, part.box, part.allowed) for part in parts), parts)
              for parts in groups.values() if len(parts) == 2]
    score, parts = max(scored, key=lambda candidate: candidate[0], default=(0, []))
    if score < .30:
        return []
    regions = [bubble_text_box(part) for part in parts]
    if any(region is None for region in regions):
        return []
    row_height = max(24, min(part.box[3] - part.box[1] for part in parts) * .35)
    regions.sort(key=lambda region: (round((region["y"] + .5 * region["h"]) / row_height), -region["x"]))
    return regions


def clean_dialogue(image, bubbles, protected=()):
    regions, _ = clean_dialogue_result(image, bubbles, protected)
    return regions


def clean_dialogue_result(image, bubbles, protected=(), progress=None):
    rgb = image[:, :, :3].copy()
    regions = []
    pixels_changed = False
    for index, bubble in enumerate(bubbles):
        check_cancelled()
        if progress:
            progress(index / len(bubbles))
        blocked = [hit for box in protected if area(hit := intersection(bubble.box, box))]
        if blocked:
            # The detection masks can be cached and reused for different projects.
            allowed = bubble.allowed.copy()
            for hit in blocked:
                allowed[window(local(hit, bubble.box))] = 0
            if not np.any(allowed):
                continue
            bubble = replace(bubble, allowed=allowed)
        crop = rgb[window(bubble.box)]
        extra, background = flat_bubble_ink(crop, bubble.allowed)
        changed = False
        lettering = extra
        if bubble.text:
            stencil = text_stencil(rgb, bubble, bubble.text)
            lettering = (stencil > 0) if extra is None else (stencil > 0) | extra
            changed = reconstruct(crop, stencil, bubble.allowed)
        if extra is not None and np.any(crop[extra] != background):
            crop[extra] = background
            changed = True
        pixels_changed |= changed
        if not changed and bubble.linked_bounds is None:
            continue
        lobes = [bubble] if bubble.linked_bounds is not None else split_linked_bubble(bubble, lettering)
        for lobe in lobes:
            placement = bubble_text_box(lobe)
            if placement is None:
                if lobe is not bubble:
                    x, y, right, bottom = lobe.text[0]
                    placement = {"x": x, "y": y, "w": right - x, "h": bottom - y}
                else:
                    x, y, right, bottom = bubble.box
                    w, h = right - x, bottom - y
                    placement = {"x": round(x + w * .13), "y": round(y + h * .18),
                                 "w": round(w * .74), "h": round(h * .64)}
                placement_box = (placement["x"], placement["y"],
                                 placement["x"] + placement["w"], placement["y"] + placement["h"])
                if any(area(intersection(placement_box, hit)) for hit in blocked):
                    continue
            placement["kind"] = bubble.kind
            if bubble.linked_bounds is not None:
                x, y, right, bottom = bubble.linked_bounds
                placement["linkedBounds"] = {"x": x, "y": y, "w": right - x, "h": bottom - y}
            if lobe.text:
                xs, ys, rights, bottoms = zip(*lobe.text)
                x, y, right, bottom = intersection(bubble.box, pad(
                    (min(xs), min(ys), max(rights), max(bottoms)), 7, rgb.shape))
                placement["sourceBounds"] = {"x": x, "y": y, "w": right - x, "h": bottom - y}
            regions.append(placement)
    regions.sort(key=lambda region: (round(region["y"] / max(48, image.shape[0] * .075)), -region["x"]))
    image[:, :, :3] = rgb
    if progress:
        progress(1)
    return regions, pixels_changed


def paint_stroke(stencil, origin, points, radius):
    path = np.asarray(points, dtype=np.int32) - np.asarray(origin, dtype=np.int32)
    if len(path) > 1:
        cv2.polylines(stencil, [path], False, 255, radius * 2)
    cv2.circle(stencil, tuple(path[0]), radius, 255, -1)
    cv2.circle(stencil, tuple(path[-1]), radius, 255, -1)
    return stencil


def stroke_stencil(bubble, points, radius):
    return paint_stroke(np.zeros_like(bubble.allowed), bubble.box[:2], points, radius) & bubble.allowed


def nearest_ink(stencil, x, y, radius):
    ys, xs = np.nonzero(stencil)
    if not len(xs):
        return False
    distances = (xs - x)**2 + (ys - y)**2
    i = int(np.argmin(distances))
    if distances[i] > radius**2:
        return False
    _, labels = cv2.connectedComponents(cv2.dilate(stencil, ellipse(min(31, radius * 2 + 1))))
    stencil[labels != labels[ys[i], xs[i]]] = 0
    return True


def retouch_artwork(image, mode, points, radius):
    rgb = image[:, :, :3]
    x, y = points[0]
    if mode == "wand":
        box = pad((x, y, x + 1, y + 1), radius * 2, rgb.shape)
        crop = rgb[window(box)].copy()
        stencil = glyph_mask(crop)
        if not nearest_ink(stencil, x - box[0], y - box[1], radius):
            return "empty"
    else:
        path_box = (min(p[0] for p in points), min(p[1] for p in points),
                    max(p[0] for p in points) + 1, max(p[1] for p in points) + 1)
        box = pad(path_box, radius, rgb.shape)
        stencil = paint_stroke(np.zeros(rgb[window(box)].shape[:2], dtype=np.uint8), box[:2], points, radius)

    # Keep enough context around the selected pixels for the inpainting model.
    context = pad(box, 55, rgb.shape)
    crop = rgb[window(context)].copy()
    mask = np.zeros(crop.shape[:2], dtype=np.uint8)
    mask[window(local(box, context))] = stencil
    lama_inpaint(crop, mask)
    rgb[window(context)][mask > 0] = crop[mask > 0]
    return "changed"


def enclosed_at(rgb, points, radius, exclusions):
    for x, y in points:
        seed = pad((x, y, x + 1, y + 1), min(radius, 12), rgb.shape)
        if any(area(intersection(seed, box)) for box in exclusions):
            continue
        enclosed = find_enclosed_bubble_around_text(rgb, seed, min_pad=125, max_pad=125)
        if enclosed is None:
            continue
        box, mask = enclosed
        if np.count_nonzero(mask) > .93 * area(box) or text_coverage(seed, box, mask) < .8:
            continue
        allowed = safe_mask(box, mask, exclusions, rgb.shape)
        if area(intersection((x, y, x + 1, y + 1), box)) and allowed[y - box[1], x - box[0]]:
            return Bubble(box, allowed, [])
    return None


def contrast_mask(crop, allowed, point, radius):
    x, y = point
    area_box = pad((x, y, x + 1, y + 1), max(12, radius * 2), crop.shape)
    within = window(area_box)
    pixels = crop[within][allowed[within] > 0]
    stencil = np.zeros_like(allowed)
    if len(pixels) < 12:
        return stencil
    # A locally flat bubble provides an independent signal for small ink fragments.
    low, high = np.percentile(pixels, [36, 64], axis=0)
    if np.max(high - low) > 14:
        return stencil
    background = np.median(pixels, axis=0)
    distance = np.max(np.abs(crop[within].astype(np.float32) - background), axis=2)
    stencil[within] = cv2.dilate((distance > 20).astype(np.uint8) * 255, ellipse(3))
    return stencil & allowed


def retouch(image, bubbles, mode, points, radius, *, original=None, exclusions=()):
    rgb = image[:, :, :3].copy()
    x, y = points[0]
    clicked = (x, y, x + 1, y + 1)
    if mode == "wand" and any(area(intersection(clicked, pad(box, 7, rgb.shape))) for box in exclusions):
        return "protected"
    if mode == "heal":
        reach = pad((min(p[0] for p in points), min(p[1] for p in points),
                     max(p[0] for p in points) + 1, max(p[1] for p in points) + 1), radius, rgb.shape)
        candidates = [(bubble, stroke_stencil(bubble, points, radius)) for bubble in bubbles
                      if area(intersection(reach, bubble.box))
                      and np.any(stroke_stencil(bubble, points, 1))]

    else:
        candidates = [(bubble, None) for bubble in bubbles if area(intersection(clicked, bubble.box))
                      and bubble.allowed[y - bubble.box[1], x - bubble.box[0]]]
    if not candidates and original is not None and mode in ("heal", "wand"):
        probes = points[::max(1, len(points) // 6)]
        bubble = enclosed_at(original[:, :, :3], probes, radius, exclusions)
        if bubble is not None:
            candidates = [(bubble, stroke_stencil(bubble, points, radius) if mode == "heal" else None)]
    if not candidates:
        return "protected"
    if mode == "heal":
        bubble, stencil = max(candidates, key=lambda item: np.count_nonzero(item[1]))
    else:
        bubble, stencil = min(candidates, key=lambda item: area(item[0].box))
    crop = rgb[window(bubble.box)]
    if mode == "wand":
        nearby = [box for box in bubble.text if area(intersection(clicked, pad(box, 6, rgb.shape)))]
        stencil = text_stencil(rgb, bubble, nearby or [pad(clicked, radius * 2, rgb.shape)])
        lx, ly = x - bubble.box[0], y - bubble.box[1]
        if not np.any(stencil):
            stencil = contrast_mask(crop, bubble.allowed, (lx, ly), radius)
        if not nearby and not nearest_ink(stencil, lx, ly, radius):
            return "empty"
    else:
        if stencil is None:
            stencil = stroke_stencil(bubble, points, radius)
        if mode == "heal" and np.any(stencil):
            sx, sy, sw, sh = cv2.boundingRect(stencil)
            hit = (sx + bubble.box[0], sy + bubble.box[1],
                   sx + sw + bubble.box[0], sy + sh + bubble.box[1])
            nearby = [box for box in bubble.text if area(intersection(hit, box))]
            ink = text_stencil(rgb, bubble, nearby or [hit]) & stencil
            if np.any(ink):
                stencil = ink
    if not reconstruct(crop, stencil, bubble.allowed):
        return "empty"
    image[:, :, :3] = rgb
    return "changed"


def selection_ink(rgb, box, kind):
    x1, y1, x2, y2 = box
    height = y2 - y1
    width = x2 - x1
    span = max(160, min(360, round(height * 3)))
    mask = np.zeros((height, width), np.uint8)
    for x in range(x1, x2, span):
        segment = (x, y1, min(x2, x + span), y2)
        context = pad(segment, 20, rgb.shape)
        ink = glyph_mask(rgb[window(context)], threshold=.30 if kind == "logo" else .42,
                         grow=7 if kind == "logo" else 5)
        mask[window(local(segment, box))] = ink[window(local(segment, context))]
    return mask


def clean_selected_area(image, box, kind, full_area=False):
    """Restore only pixels in the artwork selection explicitly drawn by the editor."""
    rgb = image[:, :, :3]
    x1, y1, x2, y2 = box
    mask = np.full((y2 - y1, x2 - x1), 255, np.uint8) if full_area else selection_ink(rgb, box, kind)
    if not np.any(mask):
        return None

    context = pad(box, 80, rgb.shape)
    source = rgb[window(context)].copy()
    selection = local(box, context)
    context_mask = np.zeros(source.shape[:2], np.uint8)
    context_mask[window(selection)] = mask
    # Keep thin narration lines at a useful resolution for the inpainting model.
    # Overlapping image context includes the neighboring masked glyphs.
    for y in range(selection[1], selection[3], 320):
        for x in range(selection[0], selection[2], 320):
            tile = (x, y, min(x + 320, selection[2]), min(y + 320, selection[3]))
            selected = context_mask[window(tile)] > 0
            if not np.any(selected):
                continue
            clip = pad(tile, 80, source.shape)
            restored = source[window(clip)].copy()
            lama_inpaint(restored, context_mask[window(clip)])
            output_box = tuple(v + context[i % 2] for i, v in enumerate(tile))
            rgb[window(output_box)][selected] = restored[window(local(tile, clip))][selected]

    rx, ry, rw, rh = cv2.boundingRect(mask)
    return intersection(box, pad((x1 + rx, y1 + ry, x1 + rx + rw, y1 + ry + rh), 6, rgb.shape))
