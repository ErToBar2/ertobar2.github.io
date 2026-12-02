"""Package native, binary BR-05 PNG predictions for UBID-ER-3D scoring."""

import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

import numpy as np
from PIL import Image
from pycocotools import mask as coco_mask


def pack(frame_list, mask_directory, output):
    roster = json.loads(frame_list.read_text(encoding="utf-8"))
    frames = roster["frames"]
    manifest = roster["submission_manifest"]
    if manifest.get("schema") != "ubid-er-3d.2d-submission.v1" or not frames:
        raise ValueError("Use the benchmark's downloadable 2D frame list.")

    names = {row["frame_id"] for row in frames}
    if len(names) != len(frames) or any(Path(name).name != name or name in ("", ".", "..") for name in names):
        raise ValueError("The frame list has invalid or duplicate frame IDs.")
    supplied = {}
    for path in mask_directory.iterdir():
        if path.suffix.casefold() != ".png" or not path.is_file():
            continue
        if path.stem in supplied:
            raise ValueError(f"Duplicate PNG masks for {path.stem}.")
        supplied[path.stem] = path
    extras = supplied.keys() - names
    if extras:
        raise ValueError(f"The mask folder contains {len(extras)} PNGs outside the frame list.")

    with TemporaryDirectory(dir=output.parent) as temp:
        candidate = Path(temp) / "submission.zip"
        with ZipFile(candidate, "w", compression=ZIP_DEFLATED) as archive:
            archive.writestr("manifest.json", json.dumps(manifest, separators=(",", ":")))
            info = ZipInfo("predictions.jsonl")
            info.compress_type = ZIP_DEFLATED
            with archive.open(info, "w") as predictions:
                for frame in frames:
                    name = frame["frame_id"]
                    if name not in supplied:
                        continue
                    height, width = frame["size"]
                    with Image.open(supplied[name]) as png:
                        if png.format != "PNG" or png.size != (width, height):
                            raise ValueError(f"{name}.png must be a {width} × {height} PNG.")
                        values = np.asarray(png)
                    if values.ndim != 2:
                        raise ValueError(f"{name}.png must be a single-channel prediction mask.")
                    if values.dtype != np.bool_:
                        foreground = int(values.max())
                        if foreground not in (0, 1, 255) or np.any((values != 0) & (values != foreground)):
                            message = "Use a binary prediction mask with 0 for background and one foreground value. The benchmark reference supplies ignore regions."
                            raise ValueError(f"{name}.png: {message}")
                        values = values != 0
                    encoded = coco_mask.encode(np.asfortranarray(values, dtype=np.uint8))
                    rle = {"size": encoded["size"], "counts": encoded["counts"].decode("ascii")}
                    row = {"frame_id": name, "segmentation": rle}
                    predictions.write((json.dumps(row, separators=(",", ":")) + "\n").encode("utf-8"))
        candidate.replace(output)
    return len(supplied)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("frames", type=Path, help="Downloaded frame list JSON")
    parser.add_argument("masks", type=Path, help="Folder containing <frame_id>.png masks for predicted frames")
    parser.add_argument("output", type=Path, help="Path for the submission ZIP")
    args = parser.parse_args()
    try:
        count = pack(args.frames, args.masks, args.output)
    except (OSError, KeyError, TypeError, ValueError) as error:
        parser.exit(1, f"Could not package predictions: {error}\n")
    print(f"Packaged {count:,} masks in {args.output}. Omitted frames are scored as no detections.")


if __name__ == "__main__":
    main()
