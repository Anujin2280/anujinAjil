"""Translate labeled lettering crops through the configured vision model."""
import base64
import io
import json
import os
from urllib.error import URLError
from urllib.request import Request, urlopen

from fastapi import HTTPException
from PIL import Image

from .cancellation import check_cancelled


def translation_ready():
    return bool(os.environ.get("INKWELL_TRANSLATION_URL") and os.environ.get("INKWELL_TRANSLATION_MODEL"))


def translate_regions(image, boxes, language):
    if not translation_ready():
        raise HTTPException(503, "Configure INKWELL_TRANSLATION_URL and INKWELL_TRANSLATION_MODEL.")
    source = Image.fromarray(image)
    results = []
    for start in range(0, len(boxes), 8):
        check_cancelled()
        content = [{"type": "text", "text":
                    f"Translate all numbered comic-lettering crops to {language}. Read only the text inside each "
                    "image. Preserve tone and names consistently. Return a JSON object whose translations key "
                    "contains an array of strings in image order. Use an empty string for unreadable text."}]
        batch = boxes[start:start + 8]
        for number, box in enumerate(batch, 1):
            crop = source.crop(box)
            crop.thumbnail((768, 768), Image.Resampling.LANCZOS)
            output = io.BytesIO()
            crop.save(output, format="PNG")
            data = base64.b64encode(output.getvalue()).decode("ascii")
            content.extend([
                {"type": "text", "text": str(number)},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64," + data}},
            ])
        headers = {"Content-Type": "application/json"}
        if key := os.environ.get("INKWELL_TRANSLATION_KEY"):
            headers["Authorization"] = "Bearer " + key
        request = Request(os.environ["INKWELL_TRANSLATION_URL"], headers=headers, data=json.dumps({
            "model": os.environ["INKWELL_TRANSLATION_MODEL"],
            "messages": [{"role": "user", "content": content}],
            "response_format": {"type": "json_object"},
        }).encode("utf-8"))
        try:
            with urlopen(request, timeout=120) as response:
                choice = json.load(response)["choices"][0]["message"]["content"]
                translations = json.loads(choice)["translations"]
            if (not isinstance(translations, list) or len(translations) != len(batch)
                    or not all(isinstance(line, str) for line in translations)):
                raise ValueError("Mismatched translation response")
        except (URLError, OSError, IndexError, KeyError, TypeError, ValueError) as exc:
            raise HTTPException(502, "The translation service did not return the expected translations.") from exc
        results.extend(line.strip() for line in translations)
    check_cancelled()
    return results
