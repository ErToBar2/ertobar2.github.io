# UBID-ER-3D benchmark submission formats

## Submit either track or both

Sign in with GitHub on the [benchmark page](https://ertobar2.github.io/UBID-ER-3D/#benchmark). Upload either track or both ZIPs together. Use predictions from the same model run for both tracks.

To add the other track later, find the run in **My submissions** and choose **Add 2D** or **Add 3D**. You can also choose the row after scoring. Check the model and run ID before publishing. Both scores will appear on the same row. **Review** reopens a private score without another upload.

The legacy combined format is a ZIP containing `br05-2d.zip` and `br05-3d.zip` at its root. Each inner ZIP follows the corresponding single-track format below.

## BR-05 3D projections

Submit one ZIP with exactly two files at its root.

| File | Contents |
| --- | --- |
| `manifest.json` | The protocol manifest from `br05-3d-grid.zip`. It identifies the benchmark, original mesh, reference, and per-face grid. Labell3D exports can also record the applied mask cleanup and surface consensus in `projection_filters`. |
| `surface_cells.npz` | A NumPy archive with numeric `cells` and `proposal_offsets` arrays or the compact surface runs described below. |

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
run and use **Export original 3D ZIP**. Run
`labell3d benchmark-score --submission submission.zip --reference reference.zip`
to verify compatibility. The current Cloud Run target accepts up to 32 MiB
per ZIP and up to 20,000 groups. The original format accepts up to 24 million cell rows.

### Compact surface runs

When the standard arrays would exceed the row or upload limit, the benchmark
exporter stores consecutive cells as runs. The outer filenames, manifest,
group order and grid stay the same. Sort custom groups by
`(face_id, u, v, orientation)` before compact export. Use a scorer that
advertises `surface_runs_supported` for compact ZIPs.

Within a face, the linear cell index is `u * (2*n - u) + 2*v + orientation`.
A run stores a length and the gap from the previous exclusive end. The
previous end resets to zero at each new group or face. The compact NPZ has
five one-dimensional arrays. Each run has one `face_id` (little-endian
uint32) and one `resolution` (little-endian uint16). For each of `gap_bytes`
and `length_bytes`, store four uint8 planes in order from least to most
significant byte. Decode with
`a.reshape(4, -1).T.copy().reshape(-1).view("<u4")` for nonempty arrays.
The uint64 `proposal_offsets` count runs. Each run has positive length,
lies within one face and belongs to one group. The scorer accepts up to
24 million runs and 4,294,967,295 represented cells. It evaluates the
original cells and their group memberships without downsampling.

### Reviewed 3D exports

The [small example ZIP](https://ertobar2.github.io/UBID-ER-3D/assets/benchmark/br05-3d-example.zip?v=br05-6) contains a single illustrative cell on face 0. The optional `review` object in `manifest.json` describes a reviewed export. The scorer validates these fields and returns them in the report. It scores the submitted cells as supplied and never reapplies filters. The metadata is self-reported.

| Field | Meaning |
| --- | --- |
| `manual_edit`, `excluded_groups` | Whether the reviewer manually excluded groups and how many. Restored groups do not count. |
| `original_groups`, `exported_groups` | Counts before review and in this ZIP. |
| `filters.minPixels`, `filters.minRegionConfidence` | Per-observation minimum region size in pixels and confidence. |
| `filters.minArea`, `filters.minViews` | Minimum surface area in m² and minimum number of cameras. |
| `filters.minBestConfidence`, `filters.minAngle`, `filters.minMapped` | Minimum best confidence, view separation in degrees and mapped fraction. |

Keep `projection_filters` for the settings used during projection. The original, unreviewed output omits `review`. No local file paths, observation names or user identities belong in the manifest.

## 2D validation and test

For the BR-05 test, you can upload a ZIP containing only binary PNGs. Use an original photo stem followed by `.png`, one 1-bit or 8-bit grayscale channel, and values of 0 and either 1 or 255. PNGs may be inside subfolders. Omitted photos count as empty. Use [2DSubmissionZipper](https://ertobar2.github.io/UBID-ER-3D/assets/benchmark/2DSubmissionZipper.py?v=br05-6) for validation or conversion to the following portable format.

Supply binary predictions for the original BR-05 photographs in `BR-05/1_images`.
Stitch tiled outputs onto each photograph's native grid.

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
