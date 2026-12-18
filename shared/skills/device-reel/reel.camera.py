"""Opt-in physical camera, lens, and linear-space compositor profiles for device-reel.

Loads the 4 iconic macro/product cinema profiles from `cameras.json` beside this
module and applies only physical optics (sensor width, focal length, DoF
aperture/blades, focus object) plus GPU linear-space Compositor Fog Glow and
optional Lens Dispersion. Never moves or rotates the camera object.

Usage inside a Blender script (4.x and 5.x):

    import importlib.util
    spec = importlib.util.spec_from_file_location("reel_camera", "<skill>/reel.camera.py")
    reel_camera = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(reel_camera)
    reel_camera.apply_camera_profile(scene, cam_obj, "alexa35-master-macro", focus_obj=screen_obj)
"""

from __future__ import annotations

import copy
import json
import math
from pathlib import Path
from typing import Any

try:
    import bpy
except ImportError:  # pragma: no cover - exercised outside Blender
    bpy = None

CAMERAS_PATH = Path(__file__).resolve().parent / "cameras.json"
SCREEN_CAM_EMISSION_SCENE_KEY = "device_reel_screen_cam_emission"
SCREEN_GLARE_THRESHOLD_MULTIPLIER = 1.15


def _load_catalog(path: Path = CAMERAS_PATH) -> dict[str, dict[str, Any]]:
    with path.open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict) or data.get("schemaVersion") != 1:
        raise ValueError(f"Unsupported cameras catalog schema in {path}")
    profiles = data.get("profiles")
    if not isinstance(profiles, dict) or not profiles:
        raise ValueError(f"Missing profiles in {path}")
    return profiles


def list_camera_profiles() -> list[str]:
    """Return available camera profile slugs in catalog order."""
    return list(_load_catalog().keys())


def load_camera_profile(slug: str | None) -> dict[str, Any] | None:
    """Return a deep copy of the named camera profile, or None for 'none'/empty.

    Raises ValueError when `slug` is unknown.
    """
    if slug is None:
        return None
    normalized = slug.strip()
    if not normalized or normalized.lower() == "none":
        return None
    profiles = _load_catalog()
    if normalized not in profiles:
        available = ", ".join(profiles.keys())
        raise ValueError(
            f"Unknown camera profile {slug!r}; expected 'none' or one of: {available}"
        )
    profile = copy.deepcopy(profiles[normalized])
    profile["slug"] = normalized
    return profile


def _has_socket(collection: Any, name: str) -> bool:
    try:
        return name in collection
    except TypeError:
        return any(getattr(sock, "name", None) == name for sock in collection)


def _get_socket(collection: Any, name: str) -> Any:
    try:
        return collection[name]
    except (KeyError, TypeError):
        for sock in collection:
            if getattr(sock, "name", None) == name:
                return sock
        raise KeyError(name)


def _read_scene_screen_cam_emission(scene: Any) -> float | None:
    """Read screen camera emission stored by `reel.lighting.py` on `scene`, if any."""
    raw: Any = None
    getter = getattr(scene, "get", None)
    if callable(getter):
        raw = getter(SCREEN_CAM_EMISSION_SCENE_KEY)
    else:
        try:
            raw = scene[SCREEN_CAM_EMISSION_SCENE_KEY]
        except (KeyError, TypeError):
            raw = getattr(scene, SCREEN_CAM_EMISSION_SCENE_KEY, None)
    if raw is None or isinstance(raw, bool):
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    return val if math.isfinite(val) and val > 0.0 else None


def _configure_glare(glare_node: Any, glare: dict[str, Any]) -> None:
    """Configure CompositorNodeGlare across Blender 5.x (sockets) and 4.x (attributes)."""
    inputs = getattr(glare_node, "inputs", ())
    if _has_socket(inputs, "Type"):
        # Blender 5.x compositor glare uses input sockets.
        _get_socket(inputs, "Type").default_value = "Fog Glow"
        if _has_socket(inputs, "Quality"):
            _get_socket(inputs, "Quality").default_value = "High"
        if _has_socket(inputs, "Threshold"):
            _get_socket(inputs, "Threshold").default_value = float(glare["threshold"])
        if _has_socket(inputs, "Smoothness"):
            _get_socket(inputs, "Smoothness").default_value = float(glare["smoothness"])
        if _has_socket(inputs, "Strength"):
            _get_socket(inputs, "Strength").default_value = float(glare["strength"])
        if _has_socket(inputs, "Size"):
            _get_socket(inputs, "Size").default_value = float(glare["size"])
    else:
        # Blender 4.x fallback uses node attributes.
        glare_node.glare_type = "FOG_GLOW"
        if hasattr(glare_node, "quality"):
            glare_node.quality = "HIGH"
        if hasattr(glare_node, "threshold"):
            glare_node.threshold = float(glare["threshold"])
        if hasattr(glare_node, "mix"):
            # Blender 4.x mix ranges [-1 (original) .. 0 (50/50) .. 1 (glare only)].
            glare_node.mix = max(-1.0, min(1.0, float(glare["strength"]) - 1.0))
        if hasattr(glare_node, "size"):
            # Blender 4.x Fog Glow size is an integer in [6..9].
            glare_node.size = max(6, min(9, int(round(6 + float(glare["size"]) * 3))))


def _configure_lensdist(lensdist_node: Any, dispersion: float) -> None:
    """Configure CompositorNodeLensdist with zero geometric distortion and Fit enabled."""
    inputs = getattr(lensdist_node, "inputs", ())
    if _has_socket(inputs, "Distortion"):
        _get_socket(inputs, "Distortion").default_value = 0.0
    if _has_socket(inputs, "Dispersion"):
        _get_socket(inputs, "Dispersion").default_value = float(dispersion)
    if _has_socket(inputs, "Fit"):
        _get_socket(inputs, "Fit").default_value = True
    elif hasattr(lensdist_node, "use_fit"):
        lensdist_node.use_fit = True


def _ensure_group_output_socket(tree: Any) -> None:
    interface = getattr(tree, "interface", None)
    if interface is None:
        return
    items = getattr(interface, "items_tree", ())
    for item in items:
        if (
            getattr(item, "in_out", None) == "OUTPUT"
            and getattr(item, "name", None) == "Image"
        ):
            return
    interface.new_socket(
        name="Image", in_out="OUTPUT", socket_type="NodeSocketColor"
    )


def _apply_compositor(scene: Any, profile: dict[str, Any]) -> Any:
    render = getattr(scene, "render", None)
    if render is not None:
        if hasattr(render, "use_compositing"):
            render.use_compositing = True
        if hasattr(render, "compositor_device"):
            try:
                render.compositor_device = "GPU"
            except (AttributeError, TypeError, ValueError):
                pass

    use_node_group = hasattr(scene, "compositing_node_group")
    if use_node_group:
        # Blender 5.x path: scene.compositing_node_group + NodeGroupOutput
        tree = scene.compositing_node_group
        if tree is None:
            if bpy is None:
                raise RuntimeError(
                    "Blender bpy module is required to create a new CompositorNodeTree"
                )
            tree = bpy.data.node_groups.new(
                f"ReelCamera_{profile['slug']}", "CompositorNodeTree"
            )
            scene.compositing_node_group = tree
        _ensure_group_output_socket(tree)
        output_node_type = "NodeGroupOutput"
    else:
        # Blender 4.x fallback: scene.use_nodes + scene.node_tree + CompositorNodeComposite
        scene.use_nodes = True
        tree = scene.node_tree
        output_node_type = "CompositorNodeComposite"

    tree.nodes.clear()

    rl = tree.nodes.new("CompositorNodeRLayers")
    glare = tree.nodes.new("CompositorNodeGlare")
    glare_cfg = dict(profile["glare"])
    screen_cam_emission = _read_scene_screen_cam_emission(scene)
    if screen_cam_emission is not None:
        glare_cfg["threshold"] = max(
            float(glare_cfg["threshold"]),
            SCREEN_GLARE_THRESHOLD_MULTIPLIER * screen_cam_emission,
        )
    _configure_glare(glare, glare_cfg)

    tree.links.new(_get_socket(rl.outputs, "Image"), _get_socket(glare.inputs, "Image"))
    last_node = glare

    dispersion = float(profile.get("dispersion", 0.0))
    if dispersion > 0.0:
        lensdist = tree.nodes.new("CompositorNodeLensdist")
        _configure_lensdist(lensdist, dispersion)
        tree.links.new(
            _get_socket(last_node.outputs, "Image"),
            _get_socket(lensdist.inputs, "Image"),
        )
        last_node = lensdist

    output_node = tree.nodes.new(output_node_type)
    target_socket = (
        _get_socket(output_node.inputs, "Image")
        if _has_socket(output_node.inputs, "Image")
        else output_node.inputs[0]
    )
    tree.links.new(_get_socket(last_node.outputs, "Image"), target_socket)
    return tree


def apply_camera_profile(
    scene: Any,
    cam_obj: Any,
    profile_slug: str | None,
    *,
    focus_obj: Any = None,
    fstop_override: float | None = None,
    apply_compositor: bool = True,
) -> dict[str, Any] | None:
    """Apply an optical camera+lens profile and linear GPU compositor to `scene`/`cam_obj`.

    Passing `None`, `""`, or `"none"` leaves the camera and compositor untouched
    and returns `None`. Never changes `cam_obj` location, rotation, or animation.
    """
    profile = load_camera_profile(profile_slug)
    if profile is None:
        return None

    cam = cam_obj.data
    cam.sensor_width = float(profile["sensorWidthMm"])
    cam.lens = float(profile["lensMm"])
    cam.dof.use_dof = True
    cam.dof.aperture_fstop = float(
        fstop_override if fstop_override is not None else profile["fstop"]
    )
    cam.dof.aperture_blades = int(profile["blades"])
    if focus_obj is not None:
        cam.dof.focus_object = focus_obj

    if apply_compositor:
        _apply_compositor(scene, profile)

    return profile
