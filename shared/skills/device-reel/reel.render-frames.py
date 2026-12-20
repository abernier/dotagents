"""Render frames 1 to LAST (every STEP-th frame) of the open Blender file as PNG, skipping the ones already there.

    blender -b shot.blend --python reel.render-frames.py -- OUT PERCENT SAMPLES LAST ENGINE [STEP]

ENGINE is "eevee" or "cycles". STEP defaults to 1 (or REEL_FRAME_STEP env var). Each frame
is rendered beside its final name and moved into place once whole, so a frame that exists
is a finished frame and a killed run resumes at the first missing one. Colours go through
the file's own view transform; Cycles renders on the device the file and Blender's
preferences select.

reel-render-shot runs this and counts the result: read its header for the contract.
"""

import os
import sys

import bpy

argv = sys.argv[sys.argv.index("--") + 1 :]
out, percent, samples, last, engine = argv[:5]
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

for frame in range(1, int(last) + 1, step):
    final = os.path.join(out, f"{frame:04d}.png")
    if os.path.exists(final):
        continue
    scene.frame_set(frame)
    render.filepath = os.path.join(out, f".rendering-{frame:04d}")
    bpy.ops.render.render(write_still=True)
    os.replace(render.filepath + ".png", final)
    print(f"reel frame {frame}/{last}", flush=True)
