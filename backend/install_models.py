"""Install the pinned Koma Studio model assets used by this app."""
import hashlib
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import Request, urlopen

ASSETS = {
    "layout": ("ogkalu/comic-text-and-bubble-detector", "detector-v4-s_int8.onnx",
               "5fe9e4f576e49d4e7e8b0e029d6d3cdc252abd4694113e1cae120e62c931ea79"),
    "bubble": ("mednasserallah/manga109-segmentation-bubble-onnx", "manga109_segmentation_bubble_1024.onnx",
               "593cae61f4c9ffc773fee34d55c28069390d19415c24dc04600f983311618ea3"),
    "glyphs": ("DeWoke/comic-text-mask-onnx", "model.onnx",
               "39bc654215441407f2df02177af0143c176af338770ae0da6cd9fad3197dc853"),
    "lama": ("Carve/LaMa-ONNX", "lama_fp32.onnx",
             "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6"),
}
WEIGHTS = Path(os.environ.get("INKWELL_MODEL_DIR", Path(__file__).with_name("weights")))


def matches_checksum(path, checksum):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(2**20):
            digest.update(chunk)
    return digest.hexdigest() == checksum


def install():
    WEIGHTS.mkdir(parents=True, exist_ok=True)
    for name, (repo, filename, checksum) in ASSETS.items():
        target = WEIGHTS / (name + ".onnx")
        if target.is_file() and matches_checksum(target, checksum):
            print(f"{name}: verified")
            continue
        url = f"https://huggingface.co/{repo}/resolve/main/{filename}?download=true"
        temporary = None
        try:
            with NamedTemporaryFile(dir=WEIGHTS, delete=False) as destination:
                temporary = Path(destination.name)
                checksum_actual = hashlib.sha256()
                with urlopen(Request(url, headers={"User-Agent": "Inkwell model installer"}), timeout=90) as source:
                    while chunk := source.read(2**20):
                        destination.write(chunk)
                        checksum_actual.update(chunk)
            if checksum_actual.hexdigest() != checksum:
                raise RuntimeError(f"Unexpected SHA-256 for {repo}/{filename}")
            temporary.replace(target)
            print(f"{name}: installed and verified")
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    install()
