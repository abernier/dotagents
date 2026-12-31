"""Pack a Blender shot into a portable, self-contained directory ready to archive.

    blender -b shot.blend --python reel.bundle.py -- STAGE_DIR META_JSON

Packs all packable datablocks (images, textures, fonts) into STAGE_DIR/shot.blend,
copies non-packable external files (movie textures, image sequences, volumes,
caches, external sounds) into STAGE_DIR/media/ with portable relative `//media/...`
paths, verifies nothing is missing, and writes scene metadata to META_JSON.
"""

import json
import os
import re
import shutil
import sys

import bpy

argv = sys.argv[sys.argv.index("--") + 1 :]
if len(argv) < 2:
    sys.exit("usage: reel.bundle.py -- STAGE_DIR META_JSON")

stage_dir = os.path.abspath(argv[0])
meta_path = os.path.abspath(argv[1])
media_dir = os.path.join(stage_dir, "media")
os.makedirs(stage_dir, exist_ok=True)

copied_files: dict[str, str] = {}
media_entries: list[str] = []
next_index = 0


def copy_external_file(raw_path: str, library=None) -> str:
    global next_index
    abs_path = os.path.abspath(bpy.path.abspath(raw_path, library=library))
    if not os.path.isfile(abs_path):
        sys.exit(f"missing external file referenced by blend: {raw_path} ({abs_path})")
    real = os.path.realpath(abs_path)
    if real in copied_files:
        return copied_files[real]
    os.makedirs(media_dir, exist_ok=True)
    safe_base = re.sub(r"[^A-Za-z0-9._-]+", "_", os.path.basename(abs_path))
    rel_name = f"{next_index:02d}-{safe_base}"
    next_index += 1
    dest = os.path.join(media_dir, rel_name)
    shutil.copy2(abs_path, dest)
    rel_path = f"media/{rel_name}"
    copied_files[real] = rel_path
    media_entries.append(rel_path)
    return rel_path


def copy_image_sequence(raw_path: str, library=None) -> str:
    global next_index
    abs_path = os.path.abspath(bpy.path.abspath(raw_path, library=library))
    src_dir = os.path.dirname(abs_path)
    base = os.path.basename(abs_path)
    if not os.path.isdir(src_dir):
        sys.exit(f"missing image sequence directory referenced by blend: {raw_path} ({src_dir})")
    ext = os.path.splitext(base)[1].lower()
    stem = os.path.splitext(base)[0]
    match = re.match(r"^(.*?)(\d+)$", stem)
    prefix = match.group(1) if match else ""

    seq_key = f"seq:{os.path.realpath(src_dir)}:{prefix}:{ext}"
    if seq_key in copied_files:
        return f"{copied_files[seq_key]}/{base}"

    seq_name = f"seq-{next_index:02d}"
    next_index += 1
    dest_dir = os.path.join(media_dir, seq_name)
    os.makedirs(dest_dir, exist_ok=True)

    matched = 0
    for name in sorted(os.listdir(src_dir)):
        if name.startswith("."):
            continue
        full = os.path.join(src_dir, name)
        if not os.path.isfile(full):
            continue
        if os.path.splitext(name)[1].lower() != ext:
            continue
        if prefix and not name.startswith(prefix):
            continue
        shutil.copy2(full, os.path.join(dest_dir, name))
        media_entries.append(f"media/{seq_name}/{name}")
        matched += 1
    if matched == 0:
        sys.exit(f"empty image sequence referenced by blend: {raw_path} ({src_dir})")

    rel_dir = f"media/{seq_name}"
    copied_files[seq_key] = rel_dir
    return f"{rel_dir}/{base}"


# 1. Relocate non-packable external media to portable //media/... paths.
for img in bpy.data.images:
    if img.source == "MOVIE" and img.filepath:
        rel = copy_external_file(img.filepath, library=img.library)
        img.filepath = f"//{rel}"
        img.filepath_raw = f"//{rel}"
    elif img.source == "SEQUENCE" and img.filepath:
        rel = copy_image_sequence(img.filepath, library=img.library)
        img.filepath = f"//{rel}"
        img.filepath_raw = f"//{rel}"
    elif img.source == "FILE" and img.filepath and img.packed_file is None:
        abs_path = os.path.abspath(bpy.path.abspath(img.filepath, library=img.library))
        if not os.path.isfile(abs_path):
            sys.exit(f"missing image referenced by blend: {img.filepath} ({abs_path})")
        img.pack()

for sound in bpy.data.sounds:
    if sound.filepath and sound.packed_file is None:
        rel = copy_external_file(sound.filepath, library=sound.library)
        sound.filepath = f"//{rel}"

for cache in getattr(bpy.data, "cache_files", []):
    if getattr(cache, "filepath", ""):
        rel = copy_external_file(cache.filepath, library=cache.library)
        cache.filepath = f"//{rel}"

for vol in getattr(bpy.data, "volumes", []):
    if getattr(vol, "filepath", ""):
        rel = copy_external_file(vol.filepath, library=vol.library)
        vol.filepath = f"//{rel}"

for lib in bpy.data.libraries:
    if lib.filepath:
        rel = copy_external_file(lib.filepath)
        lib.filepath = f"//{rel}"

# 2. Pack any remaining packable datablocks (fonts, textures, etc.).
try:
    bpy.ops.file.pack_all()
except RuntimeError as exc:
    # Blender may report a warning when movie/sequence images cannot be packed;
    # we already relocated those to //media/. Re-raise only if an image file is missing.
    if "Unable to pack file" in str(exc) and "not found" in str(exc):
        sys.exit(str(exc))

# 3. Save self-contained blend without remapping our //media/... paths.
out_blend = os.path.join(stage_dir, "shot.blend")
bpy.ops.wm.save_as_mainfile(filepath=out_blend, compress=True, relative_remap=False)

scene = bpy.context.scene
render = scene.render
raw_engine = render.engine
engine = "cycles" if raw_engine == "CYCLES" else "eevee"
samples = (
    int(scene.cycles.samples)
    if engine == "cycles"
    else int(getattr(scene.eevee, "taa_render_samples", 16))
)
fps = render.fps / (render.fps_base or 1.0)

meta = {
    "blenderVersion": bpy.app.version_string.split()[0],
    "blenderMinor": f"{bpy.app.version[0]}.{bpy.app.version[1]}",
    "engine": engine,
    "samples": samples,
    "percent": int(render.resolution_percentage),
    "resolution": [int(render.resolution_x), int(render.resolution_y)],
    "fps": round(fps, 3),
    "frameStart": int(scene.frame_start),
    "frameEnd": int(scene.frame_end),
    "media": sorted(media_entries),
}

with open(meta_path, "w", encoding="utf-8") as handle:
    json.dump(meta, handle, indent=2)
    handle.write("\n")
