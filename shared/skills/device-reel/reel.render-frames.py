"""Render frames START to END (every STEP-th frame) of the open Blender file as PNG, skipping the ones already there.

    blender -b shot.blend --python reel.render-frames.py -- OUT PERCENT SAMPLES LAST_OR_RANGE ENGINE [STEP]

LAST_OR_RANGE is either LAST (renders 1..LAST) or START-END (renders START..END).
ENGINE is "eevee" or "cycles". STEP defaults to 1 (or REEL_FRAME_STEP env var).
Optional REEL_BLENDER_VERSION (e.g. "5.2") aborts if this Blender's major.minor
does not match. Each frame is rendered beside its final name and moved into place
once whole, so a frame that exists is a finished frame and a killed run resumes at
the first missing one. Colours go through the file's own view transform; Cycles
auto-enables an available GPU backend when Preferences have none set and uses
deterministic per-frame seeds so chunks rendered across machines match cleanly.

reel-render-shot runs this and counts the result: read its header for the contract.
"""

import os
import sys

import bpy


def parse_range(raw: str) -> tuple[int, int]:
    if "-" in raw:
        parts = raw.split("-", 1)
        try:
            start, end = int(parts[0]), int(parts[1])
        except ValueError:
            sys.exit(f"invalid frame range: {raw}")
    else:
        try:
            start, end = 1, int(raw)
        except ValueError:
            sys.exit(f"invalid frame count: {raw}")
    if start < 1 or end < start:
        sys.exit(f"frame range must satisfy 1 <= start <= end, got {start}-{end}")
    return start, end


def ensure_cycles_gpu_device() -> None:
    addon = bpy.context.preferences.addons.get("cycles")
    if addon is None:
        return
    prefs = addon.preferences
    if getattr(prefs, "compute_device_type", "NONE") != "NONE":
        return
    for backend in ("METAL", "OPTIX", "CUDA", "HIP", "ONEAPI"):
        try:
            prefs.compute_device_type = backend
            prefs.get_devices()
        except Exception:
            continue
        gpu_devices = [d for d in prefs.devices if getattr(d, "type", "CPU") != "CPU"]
        if gpu_devices:
            for device in prefs.devices:
                device.use = getattr(device, "type", "CPU") != "CPU"
            return
    try:
        prefs.compute_device_type = "NONE"
    except Exception:
        pass


required_version = os.environ.get("REEL_BLENDER_VERSION", "").strip()
if required_version:
    actual_minor = f"{bpy.app.version[0]}.{bpy.app.version[1]}"
    actual_full = bpy.app.version_string.split()[0]
    if actual_minor != required_version and not actual_full.startswith(required_version + ".") and actual_full != required_version:
        sys.exit(
            f"Blender version mismatch: required {required_version}, found {bpy.app.version_string}"
        )

argv = sys.argv[sys.argv.index("--") + 1 :]
out, percent, samples, raw_range, engine = argv[:5]
start, end = parse_range(raw_range)
step = int(argv[5]) if len(argv) > 5 else int(os.environ.get("REEL_FRAME_STEP", "1"))
if step < 1:
    sys.exit(f"frame step must be >= 1, got {step}")
out = os.path.abspath(out)
os.makedirs(out, exist_ok=True)

scene = bpy.context.scene
render = scene.render

# EEVEE's identifier changed between Blender versions: take the first one this Blender accepts.
identifiers = {"cycles": ["CYCLES"], "eevee": ["BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"]}[engine]
for identifier in identifiers:
    try:
        render.engine = identifier
        break
    except TypeError:
        continue
else:
    sys.exit(f"this Blender has no {engine} engine among {identifiers}")

if engine == "cycles":
    scene.cycles.samples = int(samples)
    if os.environ.get("REEL_SEED_MODE") != "scene" and hasattr(scene.cycles, "use_animated_seed"):
        scene.cycles.use_animated_seed = True
    if getattr(scene.cycles, "device", "CPU") == "GPU":
        ensure_cycles_gpu_device()
    if (
        getattr(scene.cycles, "use_denoising", False)
        and getattr(scene.cycles, "device", "CPU") == "GPU"
        and hasattr(scene.cycles, "denoising_use_gpu")
    ):
        try:
            scene.cycles.denoising_use_gpu = True
        except Exception:
            pass
else:
    scene.eevee.taa_render_samples = int(samples)

render.resolution_percentage = int(percent)
settings = render.image_settings
if hasattr(settings, "media_type"):
    settings.media_type = "IMAGE"
settings.file_format = "PNG"
render.use_file_extension = True

total = ((end - start) // step) + 1
for index, frame in enumerate(range(start, end + 1, step), start=1):
    final = os.path.join(out, f"{frame:04d}.png")
    if os.path.exists(final):
        continue
    scene.frame_set(frame)
    render.filepath = os.path.join(out, f".rendering-{frame:04d}")
    bpy.ops.render.render(write_still=True)
    os.replace(render.filepath + ".png", final)
    print(f"reel frame {frame}/{end} ({index}/{total})", flush=True)
