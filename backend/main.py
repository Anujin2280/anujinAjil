import base64
from collections import OrderedDict
import hashlib
import io
import logging
import json
from typing import Annotated, Literal

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse
import numpy as np
from PIL import Image, ImageOps
from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from .cancellation import cancel, check_cancelled, operation as track_operation, operation_progress, report_progress
from .cleanup import (
    available, bubble_text_box, clean_dialogue_result, clean_selected_area, clicked_bubble_outlines,
    detect_dialogue, guided_bubble_placements, has_cut_bubble, inference_lock, linked_region_placements,
    retouch, retouch_artwork, text_coverage,
)

from .translation import translate_regions, translation_ready

app = FastAPI()
logger = logging.getLogger(__name__)
MAX_UPLOAD = 35 * 1024 * 1024
MAX_PIXELS = 40_000_000
detection_cache = OrderedDict()
PageCoordinate = Annotated[int, Field(ge=0)]
ProtectedRegions = TypeAdapter(list[tuple[PageCoordinate, PageCoordinate, PageCoordinate, PageCoordinate]])


@app.post("/cancel/{job_id}", status_code=204)
def stop(job_id: str):
    cancel(job_id)


@app.get("/progress/{job_id}")
async def progress(job_id: str):
    return {"progress": operation_progress(job_id)}


@app.get("/health")
def health():
    return {"status": "ok", "engine": "Koma Studio ONNX", "ai_ready": available(), "translation_ready": translation_ready()}


def unpack(file):
    raw = file.file.read(MAX_UPLOAD + 1)
    if len(raw) > MAX_UPLOAD:
        raise HTTPException(413, "This page exceeds the 35 MB cleanup limit.")
    try:
        with Image.open(io.BytesIO(raw)) as image:
            if image.width * image.height > MAX_PIXELS:
                raise HTTPException(413, "This page exceeds the 40 megapixel cleanup limit.")
            profile = image.info.get("icc_profile") if image.mode in ("RGB", "RGBA") else None
            return raw, np.array(ImageOps.exif_transpose(image).convert("RGBA")), profile
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise HTTPException(422, "Could not decode the page image.") from exc


def page_result(request, metadata, image=None, profile=None):
    if image is not None:
        page = Image.fromarray(image)
        output = io.BytesIO()
        page.save(output, format="PNG", icc_profile=profile, compress_level=1)
        png = output.getvalue()
    else:
        png = None
    if "application/vnd.inkwell.page" not in request.headers.get("accept", ""):
        return {**metadata, "image": "data:image/png;base64," + base64.b64encode(png).decode() if png else None}

    if png is None:
        return {**metadata, "image": None}

    page.thumbnail((144, 192))
    preview = io.BytesIO()
    page.save(preview, format="WEBP", quality=78, method=1)
    metadata["preview"] = "data:image/webp;base64," + base64.b64encode(preview.getvalue()).decode()
    payload = json.dumps(metadata, separators=(",", ":")).encode()
    return StreamingResponse(
        iter((len(payload).to_bytes(4, "big"), payload, png)),
        media_type="application/vnd.inkwell.page",
        headers={"Content-Length": str(4 + len(payload) + len(png))},
    )


def get_bubbles(raw, image, progress=None):
    key = hashlib.sha256(raw).digest()
    if key not in detection_cache:
        exclusions = []
        bubbles = detect_dialogue(np.ascontiguousarray(image[:, :, :3]), exclusions, progress)
        detection_cache[key] = bubbles, exclusions
        if len(detection_cache) > 4:
            detection_cache.popitem(last=False)
    elif progress:
        progress(1)
    detection_cache.move_to_end(key)
    return detection_cache[key]


def check_models():
    if not available():
        raise HTTPException(503, "AI models are missing. Run python -m backend.install_models.")


def load_pages(file, reference):
    raw, image, profile = unpack(file)
    reference_raw, original = (raw, image) if reference is None else unpack(reference)[:2]
    if original.shape != image.shape:
        raise HTTPException(422, "The reference image dimensions differ from the page.")
    return image, profile, reference_raw, original


@app.post("/translate")
def translate(request: Request, file: UploadFile = File(...),
              regions: str = Form(...), language: str = Form(..., min_length=1, max_length=60)):
    try:
        boxes = ProtectedRegions.validate_json(regions)
    except ValidationError as exc:
        raise HTTPException(422, "Invalid translation regions.") from exc
    if not 1 <= len(boxes) <= 64:
        raise HTTPException(422, "Select between 1 and 64 regions per translation request.")
    _, image, _ = unpack(file)
    height, width = image.shape[:2]
    if any(not (0 <= x < right <= width and 0 <= y < bottom <= height)
           for x, y, right, bottom in boxes):
        raise HTTPException(422, "A translation region is outside the page.")
    with track_operation(request):
        return {"translations": translate_regions(image, boxes, language)}


@app.post("/check-seam")
def check_seam(file: UploadFile = File(...), seam: int = Form(...)):
    _, image, _ = unpack(file)
    if not 8 <= seam <= image.shape[0] - 8:
        raise HTTPException(422, "Invalid page seam.")
    return {"merge": has_cut_bubble(np.ascontiguousarray(image[:, :, :3]), seam)}


@app.post("/clean")
def clean(request: Request, file: UploadFile = File(...), reference: UploadFile | None = File(None),
          protected_regions: str | None = Form(None)):
    check_models()
    try:
        protected = ProtectedRegions.validate_json(protected_regions) if protected_regions else []
    except ValidationError as exc:
        raise HTTPException(422, "Invalid protected text regions.") from exc
    try:
        with track_operation(request):
            image, profile, reference_raw, original = load_pages(file, reference)
            report_progress(.08)
            with inference_lock:
                check_cancelled()
                bubbles, _ = get_bubbles(reference_raw, original, lambda done: report_progress(.08 + .52 * done))
                regions, changed = clean_dialogue_result(
                    image, bubbles, protected, lambda done: report_progress(.60 + .30 * done))
            check_cancelled()
            return page_result(request, {"regions": regions}, image if regions and changed else None, profile)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("AI dialogue cleanup failed")
        raise HTTPException(500, "AI cleanup could not process this page.") from exc


class Point(BaseModel):
    x: Annotated[float, Field(ge=0, allow_inf_nan=False)]
    y: Annotated[float, Field(ge=0, allow_inf_nan=False)]


class BubblePlacement(BaseModel):
    start: Point
    end: Point
    neighbors: list[Point] = Field(default_factory=list, max_length=500)
    split_linked: bool = False
    centers: tuple[Point, Point] | None = None


@app.post("/bubble-placement")
def place_in_bubble(request: Request, file: UploadFile = File(...), selection: str = Form(...)):
    try:
        operation = BubblePlacement.model_validate_json(selection)
    except ValidationError as exc:
        raise HTTPException(422, "Invalid text region.") from exc
    raw, image, _ = unpack(file)
    box = (int(operation.start.x), int(operation.start.y),
           int(operation.end.x), int(operation.end.y))
    with track_operation(request), inference_lock:
        check_cancelled()
        if operation.centers is not None:
            height, width = image.shape[:2]
            if any(center.x >= width or center.y >= height for center in operation.centers):
                raise HTTPException(422, "Choose both centers inside the page.")
            centers = [(int(center.x), int(center.y)) for center in operation.centers]
            if np.hypot(centers[0][0] - centers[1][0], centers[0][1] - centers[1][1]) < 12:
                raise HTTPException(422, "Choose two centers farther apart.")
            rgb = np.ascontiguousarray(image[:, :, :3])
            outlines = list(clicked_bubble_outlines(rgb, centers))
            placements = guided_bubble_placements(outlines, centers)
            if not placements and available():
                check_cancelled()
                bubbles, _ = get_bubbles(raw, image)
                placements = guided_bubble_placements([*outlines, *bubbles], centers)
            return {"regions": placements}
        check_models()
        bubbles, _ = get_bubbles(raw, image)
        if operation.split_linked:
            return {"regions": linked_region_placements(bubbles, box)}
        scores = [(text_coverage(box, bubble.box, bubble.allowed), bubble) for bubble in bubbles]
        score, bubble = max(scores, key=lambda item: item[0], default=(0, None))
        if score < .12:
            return {"region": None}
        focus = ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)
        return {"region": bubble_text_box(bubble, focus, [(p.x, p.y) for p in operation.neighbors])}


class Stroke(BaseModel):
    mode: Literal["wand", "heal", "brush"]
    scope: Literal["dialogue", "artwork"] = "dialogue"
    radius: Annotated[int, Field(ge=3, le=100)]
    points: Annotated[list[Point], Field(min_length=1, max_length=5000)]


@app.post("/retouch")
def apply_retouch(
    request: Request, file: UploadFile = File(...), stroke: str = Form(...),
    reference: UploadFile | None = File(None),
):
    check_models()
    try:
        operation = Stroke.model_validate_json(stroke)
    except ValidationError as exc:
        raise HTTPException(422, "Invalid cleanup stroke.") from exc
    if operation.scope == "artwork":
        _, image, profile = unpack(file)
    else:
        image, profile, reference_raw, original = load_pages(file, reference)
    height, width = image.shape[:2]
    if any(point.x >= width or point.y >= height for point in operation.points):
        raise HTTPException(422, "The cleanup stroke lies outside the page.")
    points = [(int(point.x), int(point.y)) for point in operation.points]
    try:
        with track_operation(request), inference_lock:
            check_cancelled()
            if operation.scope == "artwork":
                state = retouch_artwork(image, operation.mode, points, operation.radius)
            else:
                bubbles, exclusions = get_bubbles(reference_raw, original)
                state = retouch(image, bubbles, operation.mode, points, operation.radius,
                                original=original, exclusions=exclusions)
        return page_result(request, {"state": state}, image if state == "changed" else None, profile)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("AI retouching failed")
        raise HTTPException(500, "AI retouch could not process this stroke.") from exc

class ArtworkSelection(BaseModel):
    start: Point
    end: Point
    kind: Literal["narration", "logo"]
    full_area: bool = False


@app.post("/clean-area")
def clean_area(request: Request, file: UploadFile = File(...), selection: str = Form(...)):
    check_models()
    try:
        operation = ArtworkSelection.model_validate_json(selection)
    except ValidationError as exc:
        raise HTTPException(422, "Invalid artwork selection.") from exc
    try:
        with track_operation(request):
            _, image, profile = unpack(file)
            height, width = image.shape[:2]
            x1, x2 = sorted((int(operation.start.x), int(operation.end.x)))
            y1, y2 = sorted((int(operation.start.y), int(operation.end.y)))
            if x2 > width or y2 > height or x2 - x1 < 8 or y2 - y1 < 8:
                raise HTTPException(422, "Draw a selection around the lettering on the page.")
            report_progress(.10)
            with inference_lock:
                check_cancelled()
                ink = clean_selected_area(image, (x1, y1, x2, y2), operation.kind, operation.full_area)
            report_progress(.90)
            if ink is None:
                return page_result(request, {"state": "empty"})
            x, y, right, bottom = ink
            region = {"x": x, "y": y, "w": right - x, "h": bottom - y} if operation.kind == "narration" else None
            return page_result(request, {"state": "changed", "region": region}, image, profile)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Selected artwork cleanup failed")
        raise HTTPException(500, "AI cleanup could not restore this selection.") from exc
