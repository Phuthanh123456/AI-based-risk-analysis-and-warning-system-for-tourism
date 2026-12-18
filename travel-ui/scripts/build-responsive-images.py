"""Generate fingerprinted WebP sizes from source photos (requires Pillow).

Run from the repository root: python travel-ui/scripts/build-responsive-images.py
Source photos and their credit files remain unchanged.
"""
import hashlib
from io import BytesIO
import json
from pathlib import Path

from PIL import Image, ImageOps


root = Path(__file__).resolve().parents[1]
public = root / "public"
output = public / "images/responsive"
output.mkdir(exist_ok=True)
manifest = {}
source_bytes = responsive_bytes = 0
for directory in ("landing", "explore"):
    for source in sorted((public / "images" / directory).glob("*.webp")):
        source_bytes += source.stat().st_size
        with Image.open(source) as original:
            image = ImageOps.exif_transpose(original).convert("RGB")
            width, height = image.size
            variants = []
            for size in sorted({min(width, size) for size in (160, 480, 960, 1440)}):
                resized = image.resize((size, round(height * size / width)), Image.Resampling.LANCZOS)
                buffer = BytesIO()
                resized.save(buffer, "WEBP", quality=74, method=6)
                data = buffer.getvalue()
                name = f"{directory}-{source.stem}-{size}.{hashlib.sha256(data).hexdigest()[:12]}.webp"
                (output / name).write_bytes(data)
                responsive_bytes += len(data)
                variants.append({"width": size, "src": "/images/responsive/" + name})
            default = min(variants, key=lambda variant: abs(variant["width"] - 960))
            manifest["/images/" + directory + "/" + source.name] = {
                "src": default["src"], "width": width, "height": height,
                "srcSet": ", ".join(f'{variant["src"]} {variant["width"]}w' for variant in variants),
            }
(root / "src/tourism/imageManifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"Generated variants for {len(manifest)} photos: {responsive_bytes:,} bytes; sources: {source_bytes:,} bytes")
