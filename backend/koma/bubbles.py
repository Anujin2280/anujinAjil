"""CPU YOLO bubble-mask decoder adapted from Koma Studio (MIT)."""

from dataclasses import dataclass

import cv2
import numpy as np

BBox = tuple[int, int, int, int]
_INPUT_SIZE = 1024
_MASK_THRESHOLD = 0.5
_LETTERBOX_PAD_VALUE = 114


@dataclass(frozen=True, slots=True)
class BubbleInstance:
    """Segmented speech-bubble detection with a tight page-space bbox and local binary crop mask."""

    bbox: BBox
    score: float
    mask_crop: np.ndarray


def _letterbox_image(rgb: np.ndarray, target_size: int = _INPUT_SIZE) -> tuple[np.ndarray, float, int, int]:
    h, w = rgb.shape[:2]
    scale = min(float(target_size) / float(max(1, h)), float(target_size) / float(max(1, w)))
    new_w = max(1, min(target_size, int(round(w * scale))))
    new_h = max(1, min(target_size, int(round(h * scale))))
    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_LINEAR
    resized = cv2.resize(rgb, (new_w, new_h), interpolation=interp)

    pad_left = (target_size - new_w) // 2
    pad_top = (target_size - new_h) // 2
    canvas = np.full((target_size, target_size, 3), _LETTERBOX_PAD_VALUE, dtype=np.uint8)
    canvas[pad_top : pad_top + new_h, pad_left : pad_left + new_w] = resized
    return canvas, scale, pad_left, pad_top


def _sigmoid(x: np.ndarray) -> np.ndarray:
    clipped = np.clip(x, -40.0, 40.0)
    return 1.0 / (1.0 + np.exp(-clipped))


def _decode_proto_crop(
    coeffs: np.ndarray,
    protos: np.ndarray,
    canvas_box: tuple[float, float, float, float],
    scale: float,
    pad_left: int,
    pad_top: int,
    img_w: int,
    img_h: int,
) -> tuple[BBox, np.ndarray] | None:
    cx1, cy1, cx2, cy2 = canvas_box
    x1 = max(0, min(img_w, int(np.floor((cx1 - pad_left) / max(scale, 1e-6)))))
    y1 = max(0, min(img_h, int(np.floor((cy1 - pad_top) / max(scale, 1e-6)))))
    x2 = max(0, min(img_w, int(np.ceil((cx2 - pad_left) / max(scale, 1e-6)))))
    y2 = max(0, min(img_h, int(np.ceil((cy2 - pad_top) / max(scale, 1e-6)))))
    if x2 - x1 < 4 or y2 - y1 < 4:
        return None

    proto_h, proto_w = protos.shape[1], protos.shape[2]
    ratio_x = float(proto_w) / float(_INPUT_SIZE)
    ratio_y = float(proto_h) / float(_INPUT_SIZE)

    px1 = max(0, min(proto_w - 1, int(np.floor(cx1 * ratio_x))))
    py1 = max(0, min(proto_h - 1, int(np.floor(cy1 * ratio_y))))
    px2 = max(px1 + 1, min(proto_w, int(np.ceil(cx2 * ratio_x))))
    py2 = max(py1 + 1, min(proto_h, int(np.ceil(cy2 * ratio_y))))

    sub_protos = protos[:, py1:py2, px1:px2]
    logits = np.tensordot(coeffs, sub_protos, axes=(0, 0)).astype(np.float32)
    probs = _sigmoid(logits)

    crop_w = x2 - x1
    crop_h = y2 - y1
    resized_prob = cv2.resize(probs, (crop_w, crop_h), interpolation=cv2.INTER_LINEAR)
    mask_crop = (resized_prob >= _MASK_THRESHOLD).astype(np.uint8) * 255
    if not np.any(mask_crop):
        return None
    return (x1, y1, x2, y2), mask_crop


class BubbleSegmenter:
    def __init__(self, session, confidence_threshold=0.46, nms_threshold=0.5):
        self.session = session
        self.input_name = session.get_inputs()[0].name
        self.confidence_threshold = confidence_threshold
        self.nms_threshold = nms_threshold

    def segment(self, rgb: np.ndarray) -> list[BubbleInstance]:

        img_h, img_w = rgb.shape[:2]
        canvas, scale, pad_left, pad_top = _letterbox_image(rgb, _INPUT_SIZE)
        tensor = (canvas.astype(np.float32) / 255.0).transpose(2, 0, 1)[np.newaxis, ...]
        outputs = self.session.run(None, {self.input_name: tensor})
        if len(outputs) < 2:
            return []

        raw_preds = np.asarray(outputs[0], dtype=np.float32)
        if raw_preds.ndim == 3:
            raw_preds = raw_preds[0]
        if raw_preds.shape[0] < raw_preds.shape[1]:
            preds = raw_preds.T
        else:
            preds = raw_preds

        raw_protos = np.asarray(outputs[1], dtype=np.float32)
        protos = raw_protos[0] if raw_protos.ndim == 4 else raw_protos
        if preds.ndim != 2 or preds.shape[1] < 5 or protos.ndim != 3:
            return []

        scores = preds[:, 4]
        confident = scores >= self.confidence_threshold
        if not np.any(confident):
            return []

        preds = preds[confident]
        scores = scores[confident]
        cx = preds[:, 0]
        cy = preds[:, 1]
        bw = preds[:, 2]
        bh = preds[:, 3]
        x1 = cx - 0.5 * bw
        y1 = cy - 0.5 * bh
        x2 = cx + 0.5 * bw
        y2 = cy + 0.5 * bh

        boxes_xywh = [[float(x1[i]), float(y1[i]), float(bw[i]), float(bh[i])] for i in range(len(preds))]
        indices = cv2.dnn.NMSBoxes(
            boxes_xywh,
            [float(s) for s in scores],
            score_threshold=self.confidence_threshold,
            nms_threshold=self.nms_threshold,
        )
        keep = np.asarray(indices, dtype=np.int64).reshape(-1)
        if keep.size == 0:
            return []

        proto_count = protos.shape[0]
        instances: list[BubbleInstance] = []
        for idx in keep.tolist():
            coeffs = preds[idx, 5 : 5 + proto_count]
            if coeffs.shape[0] != proto_count:
                continue
            decoded = _decode_proto_crop(
                coeffs=coeffs,
                protos=protos,
                canvas_box=(float(x1[idx]), float(y1[idx]), float(x2[idx]), float(y2[idx])),
                scale=scale,
                pad_left=pad_left,
                pad_top=pad_top,
                img_w=img_w,
                img_h=img_h,
            )
            if decoded is None:
                continue
            page_bbox, mask_crop = decoded
            instances.append(
                BubbleInstance(
                    bbox=page_bbox,
                    score=float(scores[idx]),
                    mask_crop=mask_crop,
                )
            )
        return instances
