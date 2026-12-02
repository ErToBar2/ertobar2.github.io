# UBID-ER-3D benchmark submission formats

## Combined BR-05 submission

Submit one ZIP with `br05-2d.zip` and `br05-3d.zip` at its root. Each inner ZIP follows the corresponding single-track format below. Use predictions from the same model run for both tracks. Labell3D’s `benchmark-project` exports all three ZIPs. Use `benchmark-bundle` to combine two already exported ZIPs, or add `--3d-zip` to the PNG-to-ZIP converter along with the path to your existing 3D ZIP.

Upload the combined ZIP through the usual form. Review both scores and publish them on one leaderboard row. If the combined ZIP exceeds the upload limit, drop both single-track ZIPs in the same submission.

## BR-05 3D projections

Submit one ZIP with exactly two files at its root.

| File | Contents |
| --- | --- |
| `manifest.json` | The exact protocol manifest from the downloaded `br05-3d-grid.zip`. It identifies the benchmark, original mesh, reference, and per-face grid. |
| `surface_cells.npz` | A NumPy archive with two numeric one-dimensional arrays named `cells` and `proposal_offsets`. |

Use the original BR-05 triangle mesh identified by the manifest's
`mesh_sha256`. Use its original vertex order for each triangle and its
original face order. The face index is zero-based. Map remeshed predictions
back to these triangles before converting them to scoring cells.

Load `resolution.npy` from the same reference bundle. For face `face_id`,
`n = resolution[face_id]`. The grid uses nominal 5 mm cells with a
face-specific subdivision count. Within a triangle with ordered vertices
A, B, C, the local point `(x, y)` is `A + x(B-A) + y(C-A)`.

| Orientation | Triangle vertices before division by `n` | Cell validity |
| --- | --- | --- |
| 0 | `(u,v), (u+1,v), (u,v+1)` | `u + v < n` |
| 1 | `(u+1,v), (u+1,v+1), (u,v+1)` | `u + v + 1 < n` |

To convert filled face-local polygons, mark a cell when its centre lies
inside or on the boundary of the predicted geometry. The centre is
`((u + d) / n, (v + d) / n)` with `d = (1 + orientation) / 3`. Preserve
holes and keep every physical instance as a separate group. Labell3D's
face rasterizer uses this same centre rule.

Use the following structured dtype in field order with no padding.

```python
cell_dtype = [
    ("face_id", "<u4"), ("u", "<u4"), ("v", "<u4"),
    ("orientation", "u1"), ("resolution", "<u4"),
]
```

Concatenate the groups into `cells`. Each group contains unique cells.
`proposal_offsets` is a little-endian unsigned 64-bit array. It begins at
0 and ends at the number of cell rows. For groups containing 4 and 7 cells,
the offsets are `[0, 4, 11]`. Use `[0]` with an empty array to report no
predicted damage. Surface scores count the union of groups. One-to-one
instance scores use group membership at IoU 0.01, 0.25, 0.50, and 0.90.

This standalone example writes a valid submission with the first cell of
face 0 as one illustrative prediction.

```python
from io import BytesIO
from zipfile import ZipFile
import numpy as np

with ZipFile("br05-3d-grid.zip") as reference:
    manifest = reference.read("manifest.json")
    resolution = np.load(BytesIO(reference.read("resolution.npy")), allow_pickle=False)

cell_dtype = [
    ("face_id", "<u4"), ("u", "<u4"), ("v", "<u4"),
    ("orientation", "u1"), ("resolution", "<u4"),
]
cells = np.array([(0, 0, 0, 0, int(resolution[0]))], dtype=cell_dtype)
payload = BytesIO()
np.savez_compressed(payload, cells=cells, proposal_offsets=np.array([0, 1], dtype="<u8"))

with ZipFile("submission.zip", "w") as submission:
    submission.writestr("manifest.json", manifest)
    submission.writestr("surface_cells.npz", payload.getvalue())
```

You can also use `labell3d benchmark-pack --cells cells.npz --output submission.zip`
to package an existing NPZ. In Labell3D, select a completed 3D prediction
run and use **Export benchmark submission**. Run
`labell3d benchmark-score --submission submission.zip --reference reference.zip`
to verify compatibility. The current Cloud Run target accepts up to 32 MiB
per ZIP. The scorer accepts up to 24 million cell rows and 20,000 groups.

## 2D validation and test

Run BR-05 test inference on the original photographs in `BR-05/1_images`.
For tile-based inference, stitch the outputs onto each photograph's native grid.

Use a ZIP with exactly `manifest.json` and UTF-8 `predictions.jsonl` at its
root. Download the frame manifest from the project page for the selected
track. Save its `submission_manifest` object as `manifest.json`. It binds
the `ubid-er-3d.2d-submission.v1` schema, track, protocol and reference
archive SHA-256. The remaining `frames` array supplies all frame IDs and
native dimensions.
Each record names a frame from the corresponding frame manifest and gives
its stitched binary mask at native resolution in compressed COCO RLE.
The `size` array is `[height, width]` and COCO runs use column-major
order. Submit at most one record per frame. An omitted frame is scored as
all background, the same as an explicit empty mask. An empty `predictions.jsonl`
reports no detections across all frames.

```json
{"frame_id":"example-frame","segmentation":{"size":[2,3],"counts":"6"}}
```

The example describes an optional empty 2-by-3 mask. The scorer evaluates
every frame in the manifest, including omitted frames. Each mask uses the
original pixel grid. Stitch tile predictions before encoding the full frame.
For a binary NumPy mask `mask`, use
`pycocotools.mask.encode(np.asfortranarray(mask, dtype=np.uint8))` and
decode its `counts` bytes as ASCII before writing the JSON record. The
frame manifest supplies the `frame_id` and expected `size` for each record.

The reference combines tile coverage by union and gives ignore pixels
precedence over overlapping foreground labels. The scorer intersects
the prediction, foreground, and ignore runs directly. Validation scores
within the tile union, averages the resulting image metrics within each
bridge, then weights the bridges equally. A zero metric denominator gives
zero. The full BR-05 test pools pixel counts across 2,329 frames. It counts
predictions outside reference tile coverage as false positives and
excludes ignore pixels.

The BR-05 test also measures 2D instance recall at IoU 0.01, 0.25, 0.50,
and 0.90. The scorer removes ignored pixels and finds 8-connected regions
separately in the predicted and reference masks for each full image. It
counts the maximum number of one-to-one matches at each cutoff and pools
the counts over reference regions across frames. The same defect can
appear in several images and counts once per connected region in each image.
