"""Opt-in Cycles screen-on studio lighting profiles for device-reel (Blender 4.x and 5.x).

Loads the 5 brand-agnostic reference lighting profiles from `lighting.json`
beside this module:

- `layered-gradient-scrim`    (polarity: any)   Overhead gradient scrim + side strips + FOA negative fill + screen-only diagonal glass sweep
- `darkfield-rim-hero`        (polarity: dark)  Near-black void + +/-120 deg 6200K/5000K rim strips + zenithal rear blade + grounding screen spill
- `swiss-industrial-tabletop` (polarity: light) Giant high-key overhead softbox (Light Linking excluded from screen) + white reflectors + bright-field black cards
- `architectural-chiaroscuro` (polarity: any)   Warm 4050K gobo sun slit across wall/plinth + cool 6000K top scrim + negative fill
- `north-window-editorial`    (polarity: any)   Large soft -95 deg 5800K north window with progressive falloff + warm 4350K room bounce + camera negative fill

Profile loading, validation, and exposure/emission math are pure Python and run
without `bpy` so unit tests can exercise them outside Blender.

Usage inside a Blender script (4.x and 5.x):

    import importlib.util
    spec = importlib.util.spec_from_file_location("reel_lighting", "<skill>/reel.lighting.py")
    reel_lighting = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(reel_lighting)
    rig = reel_lighting.apply_lighting_profile(
        scene,
        "layered-gradient-scrim",
        anchor=(0.0, 0.0, 0.0),
        device_scale=1.0,
        camera=cam_obj,
        screen_objects=[screen_obj, bezel_obj],
        set_objects=[slab_obj, back_wall_obj],
        polarity="dark",
    )
    reel_lighting.configure_screen_material(screen_obj, rig, image_path=ui_png)
"""

from __future__ import annotations

import copy
import json
import math
from pathlib import Path
from typing import Any, Sequence

try:
    import bpy
except ImportError:  # pragma: no cover - exercised outside Blender
    bpy = None

try:
    import mathutils
except ImportError:  # pragma: no cover - exercised outside Blender
    mathutils = None

LIGHTING_PATH = Path(__file__).resolve().parent / "lighting.json"
ALLOWED_POLARITIES = ("dark", "light")
ALLOWED_SIDES = ("left", "right")
ALLOWED_SPEC_KEYS = frozenset(("profile", "side", "exposure_bias", "rim"))
SCREEN_CAM_EMISSION_SCENE_KEY = "device_reel_screen_cam_emission"
MIN_GLARE_THRESHOLD_MULTIPLIER = 1.15


# ---------------------------------------------------------------------------
# Pure-Python catalog loading, resolution & photometric math (no bpy needed)
# ---------------------------------------------------------------------------

def _load_catalog_raw(path: Path = LIGHTING_PATH) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict) or data.get("schemaVersion") != 1:
        raise ValueError(f"Unsupported lighting catalog schema in {path}")
    profiles = data.get("profiles")
    if not isinstance(profiles, dict) or not profiles:
        raise ValueError(f"Missing profiles in {path}")
    return data


def load_lighting_profiles(path: Path = LIGHTING_PATH) -> dict[str, dict[str, Any]]:
    """Return a deep copy of all lighting profiles keyed by slug."""
    data = _load_catalog_raw(path)
    out: dict[str, dict[str, Any]] = {}
    for slug, entry in data["profiles"].items():
        if not isinstance(entry, dict):
            raise ValueError(f"Invalid lighting profile {slug!r} in {path}")
        copied = copy.deepcopy(entry)
        copied["slug"] = slug
        out[slug] = copied
    return out


def list_lighting_profiles(path: Path = LIGHTING_PATH) -> list[str]:
    """Return available lighting profile slugs in catalog order."""
    return list(load_lighting_profiles(path).keys())


def compute_screen_emission(target_emission: float, exposure: float) -> float:
    """Auto-compensate emission by 2**(-exposure) so AgX UI luminance stays invariant."""
    return float(target_emission) * (2.0 ** (-float(exposure)))


def _validate_finite_number(value: Any, name: str, lo: float, hi: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a number, got {type(value).__name__}")
    num = float(value)
    if not math.isfinite(num) or num < lo or num > hi:
        raise ValueError(f"{name} must be a finite number in [{lo}, {hi}], got {value!r}")
    return num


def _normalize_rim(value: Any) -> float:
    if value is None:
        return 1.0
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    return _validate_finite_number(value, "rim", 0.0, 4.0)


def _normalize_world_tint(world_tint: Any) -> tuple[float, float, float] | None:
    if world_tint is None:
        return None
    if not isinstance(world_tint, (tuple, list)) or len(world_tint) != 3:
        raise ValueError("world_tint must be a 3-element (r, g, b) sequence")
    rgb = []
    for idx, channel in enumerate(world_tint):
        if isinstance(channel, bool) or not isinstance(channel, (int, float)):
            raise ValueError(f"world_tint[{idx}] must be a number")
        val = float(channel)
        if not math.isfinite(val) or val < 0.0:
            raise ValueError(f"world_tint[{idx}] must be finite and >= 0, got {channel!r}")
        rgb.append(val)
    return (rgb[0], rgb[1], rgb[2])


def resolve_lighting_profile(
    profile_spec: str | dict[str, Any] | None,
    *,
    polarity: str | None = None,
    world_tint: Sequence[float] | None = None,
    exposure_bias: float | None = None,
    side: str | None = None,
    rim: bool | float | None = None,
    path: Path = LIGHTING_PATH,
) -> dict[str, Any] | None:
    """Resolve a lighting slug or brief config object into concrete photometric settings.

    Returns `None` for `None`, `""`, `"none"`, or `{"profile": "none"}`.
    Raises `ValueError` for unknown profiles, incompatible polarity, or invalid overrides.
    """
    if profile_spec is None:
        return None

    spec_side: Any = None
    spec_bias: Any = None
    spec_rim: Any = None

    if isinstance(profile_spec, str):
        raw_slug = profile_spec
    elif isinstance(profile_spec, dict):
        unknown_keys = sorted(set(profile_spec.keys()) - ALLOWED_SPEC_KEYS)
        if unknown_keys:
            raise ValueError(
                f"Unknown lighting config key(s): {', '.join(unknown_keys)}; "
                "expected profile, side, exposure_bias, or rim"
            )
        raw_slug = profile_spec.get("profile")
        if not isinstance(raw_slug, str) or not raw_slug.strip():
            raise ValueError("lighting.profile must be a non-empty string")
        spec_side = profile_spec.get("side")
        spec_bias = profile_spec.get("exposure_bias")
        spec_rim = profile_spec.get("rim")
    else:
        raise ValueError(
            f"Expected lighting profile slug or dict, got {type(profile_spec).__name__}"
        )

    normalized = raw_slug.strip()
    if not normalized or normalized.lower() == "none":
        return None

    catalog_raw = _load_catalog_raw(path)
    profiles = catalog_raw["profiles"]
    if normalized not in profiles:
        available = ", ".join(profiles.keys())
        raise ValueError(
            f"Unknown lighting profile {raw_slug!r}; expected 'none' or one of: {available}"
        )

    profile = copy.deepcopy(profiles[normalized])
    screen_defaults = copy.deepcopy(catalog_raw.get("screenDefaults", {}))

    allowed_polarity = profile["polarity"]
    if polarity is None:
        resolved_polarity = profile["defaultPolarity"]
    else:
        if not isinstance(polarity, str) or polarity not in ALLOWED_POLARITIES:
            raise ValueError(
                f"Invalid polarity {polarity!r}; expected 'dark' or 'light'"
            )
        if allowed_polarity != "any" and polarity != allowed_polarity:
            raise ValueError(
                f"Lighting profile {normalized!r} requires polarity {allowed_polarity!r}, "
                f"got {polarity!r}"
            )
        resolved_polarity = polarity

    mode = profile["modes"].get(resolved_polarity)
    if not isinstance(mode, dict):
        raise ValueError(
            f"Lighting profile {normalized!r} has no mode data for polarity {resolved_polarity!r}"
        )

    chosen_side = side if side is not None else (spec_side if spec_side is not None else profile["defaultSide"])
    if not isinstance(chosen_side, str) or chosen_side not in ALLOWED_SIDES:
        raise ValueError(f"Invalid side {chosen_side!r}; expected 'left' or 'right'")

    chosen_bias_raw = exposure_bias if exposure_bias is not None else (spec_bias if spec_bias is not None else 0.0)
    resolved_bias = _validate_finite_number(chosen_bias_raw, "exposure_bias", -4.0, 4.0)

    chosen_rim_raw = rim if rim is not None else spec_rim
    resolved_rim = _normalize_rim(chosen_rim_raw)

    tint_rgb = _normalize_world_tint(world_tint)
    default_world_rgb = tuple(float(c) for c in mode["worldRgb"])
    resolved_world_rgb = tint_rgb if tint_rgb is not None else default_world_rgb

    base_exposure = float(mode["exposure"])
    effective_exposure = round(base_exposure + resolved_bias, 6)

    target_cam_emission = float(screen_defaults.get("targetCamEmission", 2.18))
    screen_spill = float(mode["screenSpill"])
    cam_emission = compute_screen_emission(target_cam_emission, effective_exposure)
    spill_emission = compute_screen_emission(screen_spill, effective_exposure)

    glare_mult = float(profile.get("glareThresholdMultiplier", 1.35))
    glare_threshold = round(cam_emission * glare_mult, 3)

    default_side = profile["defaultSide"]
    x_sign = 1.0 if chosen_side == default_side else -1.0

    return {
        "slug": normalized,
        "label": profile["label"],
        "notes": profile.get("notes", ""),
        "polarity": resolved_polarity,
        "allowed_polarity": allowed_polarity,
        "side": chosen_side,
        "default_side": default_side,
        "x_sign": x_sign,
        "base_exposure": base_exposure,
        "exposure_bias": resolved_bias,
        "exposure": effective_exposure,
        "rim": resolved_rim,
        "world_rgb": resolved_world_rgb,
        "world_strength": float(mode["worldStrength"]),
        "target_cam_emission": target_cam_emission,
        "screen_spill": screen_spill,
        "cam_emission": cam_emission,
        "spill_emission": spill_emission,
        "base_color": tuple(float(c) for c in screen_defaults.get("baseColor", (0.004, 0.004, 0.004, 1.0))),
        "roughness": float(screen_defaults.get("roughness", 0.08)),
        "specular_ior_level": float(screen_defaults.get("specularIorLevel", 0.0)),
        "coat_weight": float(screen_defaults.get("coatWeight", 1.0)),
        "coat_ior": float(screen_defaults.get("coatIor", 1.35)),
        "coat_roughness": float(screen_defaults.get("coatRoughness", 0.012)),
        "glare_threshold": glare_threshold,
        "glare_threshold_multiplier": glare_mult,
        "glare_strength": float(profile.get("glareStrength", 0.10)),
        "reference_device_width_m": float(catalog_raw.get("referenceDeviceWidthM", 0.623)),
    }


# ---------------------------------------------------------------------------
# Minimal 3D vector/orientation helpers (mathutils when in Blender, pure Python otherwise)
# ---------------------------------------------------------------------------

def _as_vec3(value: Any) -> tuple[float, float, float]:
    if hasattr(value, "location"):
        loc = value.location
        return (float(loc[0]), float(loc[1]), float(loc[2]))
    return (float(value[0]), float(value[1]), float(value[2]))


def _v_add(a: tuple[float, float, float], b: tuple[float, float, float]) -> tuple[float, float, float]:
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def _v_sub(a: tuple[float, float, float], b: tuple[float, float, float]) -> tuple[float, float, float]:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _v_scale(a: tuple[float, float, float], s: float) -> tuple[float, float, float]:
    return (a[0] * s, a[1] * s, a[2] * s)


def _v_dot(a: tuple[float, float, float], b: tuple[float, float, float]) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _v_cross(a: tuple[float, float, float], b: tuple[float, float, float]) -> tuple[float, float, float]:
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def _v_norm(a: tuple[float, float, float]) -> tuple[float, float, float]:
    mag = math.sqrt(_v_dot(a, a))
    if mag <= 1e-12:
        return (0.0, -1.0, 0.0)
    return (a[0] / mag, a[1] / mag, a[2] / mag)


def _matrix3_to_euler_xyz(m: tuple[tuple[float, float, float], ...]) -> tuple[float, float, float]:
    """Convert a 3x3 column-major basis ((x0,x1,x2), (y0,y1,y2), (z0,z1,z2)) to XYZ Euler."""
    # r[row][col] = m[col][row]
    r00, r10, r20 = m[0]
    r01, r11, r21 = m[1]
    r02, r12, r22 = m[2]
    sy = max(-1.0, min(1.0, -r20))
    if abs(sy) < 0.999999:
        ry = math.asin(sy)
        rx = math.atan2(r21, r22)
        rz = math.atan2(r10, r00)
    else:
        ry = math.copysign(math.pi / 2.0, sy)
        rx = math.atan2(-r12, r11)
        rz = 0.0
    return (rx, ry, rz)


def _aim_euler(
    location: tuple[float, float, float],
    target: tuple[float, float, float],
    roll_deg: float = 0.0,
) -> tuple[float, float, float]:
    """Return XYZ Euler aiming local -Z from `location` toward `target`, then rolling around Z."""
    if mathutils is not None:
        direction = mathutils.Vector(target) - mathutils.Vector(location)
        if direction.length <= 1e-9:
            direction = mathutils.Vector((0.0, 0.0, -1.0))
        rot_m = direction.to_track_quat("-Z", "Y").to_matrix()
        if abs(roll_deg) > 1e-6:
            rot_m = rot_m @ mathutils.Matrix.Rotation(math.radians(roll_deg), 3, "Z")
        e = rot_m.to_euler()
        return (float(e.x), float(e.y), float(e.z))

    forward = _v_norm(_v_sub(target, location))
    z_axis = _v_scale(forward, -1.0)
    up_ref = (0.0, 0.0, 1.0) if abs(z_axis[2]) < 0.99 else (0.0, 1.0, 0.0)
    x_axis = _v_norm(_v_cross(up_ref, z_axis))
    y_axis = _v_norm(_v_cross(z_axis, x_axis))
    if abs(roll_deg) > 1e-6:
        c = math.cos(math.radians(roll_deg))
        s = math.sin(math.radians(roll_deg))
        rx = _v_add(_v_scale(x_axis, c), _v_scale(y_axis, s))
        ry = _v_add(_v_scale(x_axis, -s), _v_scale(y_axis, c))
        x_axis, y_axis = rx, ry
    return _matrix3_to_euler_xyz((x_axis, y_axis, z_axis))


def _aim_local_x(
    location: tuple[float, float, float],
    target: tuple[float, float, float],
    roll_deg: float = 0.0,
) -> tuple[float, float, float]:
    """Return unit local +X axis for an object aimed -Z from `location` to `target` with Z roll."""
    if mathutils is not None:
        direction = mathutils.Vector(target) - mathutils.Vector(location)
        if direction.length <= 1e-9:
            direction = mathutils.Vector((0.0, 0.0, -1.0))
        rot_m = direction.to_track_quat("-Z", "Y").to_matrix()
        if abs(roll_deg) > 1e-6:
            rot_m = rot_m @ mathutils.Matrix.Rotation(math.radians(roll_deg), 3, "Z")
        v = rot_m @ mathutils.Vector((1.0, 0.0, 0.0))
        return (float(v.x), float(v.y), float(v.z))

    forward = _v_norm(_v_sub(target, location))
    z_axis = _v_scale(forward, -1.0)
    up_ref = (0.0, 0.0, 1.0) if abs(z_axis[2]) < 0.99 else (0.0, 1.0, 0.0)
    x_axis = _v_norm(_v_cross(up_ref, z_axis))
    y_axis = _v_norm(_v_cross(z_axis, x_axis))
    if abs(roll_deg) > 1e-6:
        c = math.cos(math.radians(roll_deg))
        s = math.sin(math.radians(roll_deg))
        x_axis = _v_add(_v_scale(x_axis, c), _v_scale(y_axis, s))
    return _v_norm(x_axis)


# ---------------------------------------------------------------------------
# Blender 4.x / 5.x compatibility helpers
# ---------------------------------------------------------------------------

def _blender_version(bpy_mod: Any) -> tuple[int, int, int]:
    app = getattr(bpy_mod, "app", None)
    ver = getattr(app, "version", None)
    if isinstance(ver, tuple) and len(ver) >= 3:
        return (int(ver[0]), int(ver[1]), int(ver[2]))
    return (5, 0, 0)


def _ensure_nodes(datablock: Any, bpy_mod: Any) -> Any:
    """Guard `.use_nodes = True` for Blender < 5.1 (always node-based in 5.1+)."""
    if _blender_version(bpy_mod) < (5, 1, 0) and hasattr(datablock, "use_nodes"):
        datablock.use_nodes = True
    return datablock.node_tree


def _has_socket(collection: Any, name: str) -> bool:
    try:
        return name in collection
    except TypeError:
        return any(getattr(sock, "name", None) == name for sock in collection)


def _get_socket(collection: Any, name: str, *, prefer_enabled: bool = True) -> Any:
    """Resolve a Blender node socket by name, preferring enabled sockets on Blender 4.x/5.x."""
    if prefer_enabled:
        try:
            for sock in collection:
                if getattr(sock, "name", None) == name and getattr(sock, "enabled", True):
                    return sock
        except TypeError:
            pass
    try:
        return collection[name]
    except (KeyError, TypeError):
        for sock in collection:
            if getattr(sock, "name", None) == name:
                return sock
        raise KeyError(name)


def _set_light_linking(
    bpy_mod: Any,
    light_obj: Any,
    objects: Sequence[Any],
    state: str,
    col_name: str,
) -> Any:
    """Attach object-level Light Linking (`EXCLUDE` or `INCLUDE`) on a light Object."""
    valid = [obj for obj in objects if obj is not None]
    if not valid:
        return None
    col = bpy_mod.data.collections.new(col_name)
    light_obj.light_linking.receiver_collection = col
    for obj in valid:
        col.objects.link(obj)
    for co in col.collection_objects:
        co.light_linking.link_state = state
    return col


def _ensure_rig_collection(bpy_mod: Any, scene: Any, name: str) -> Any:
    col = bpy_mod.data.collections.new(name)
    scene.collection.children.link(col)
    return col


def _create_quad_object(
    bpy_mod: Any,
    collection: Any,
    name: str,
    location: tuple[float, float, float],
    rotation_euler: tuple[float, float, float],
    scale: tuple[float, float, float],
    material: Any,
) -> Any:
    mesh = bpy_mod.data.meshes.new(f"{name}_Mesh")
    mesh.from_pydata(
        [(-0.5, -0.5, 0.0), (0.5, -0.5, 0.0), (0.5, 0.5, 0.0), (-0.5, 0.5, 0.0)],
        [],
        [(0, 1, 2, 3)],
    )
    if hasattr(mesh, "update"):
        mesh.update()
    obj = bpy_mod.data.objects.new(name, mesh)
    obj.location = location
    obj.rotation_euler = rotation_euler
    obj.scale = scale
    obj.data.materials.append(material)
    collection.objects.link(obj)
    return obj


def _set_world(
    bpy_mod: Any,
    scene: Any,
    rgb: tuple[float, float, float],
    strength: float,
    name: str = "ReelLightingWorld",
) -> Any:
    world = bpy_mod.data.worlds.new(name)
    scene.world = world
    nt = _ensure_nodes(world, bpy_mod)
    bg = nt.nodes.get("Background") if hasattr(nt.nodes, "get") else None
    if bg is None:
        for node in nt.nodes:
            if getattr(node, "bl_idname", "") == "ShaderNodeBackground" or getattr(node, "name", "") == "Background":
                bg = node
                break
    if bg is None:
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputWorld")
        bg = nt.nodes.new("ShaderNodeBackground")
        nt.links.new(_get_socket(bg.outputs, "Background"), _get_socket(out.inputs, "Surface"))
    _get_socket(bg.inputs, "Color").default_value = (rgb[0], rgb[1], rgb[2], 1.0)
    _get_socket(bg.inputs, "Strength").default_value = float(strength)
    return world


def _add_gradient_area_light(
    bpy_mod: Any,
    collection: Any,
    name: str,
    location: tuple[float, float, float],
    target: tuple[float, float, float],
    *,
    size_x: float,
    size_y: float,
    energy: float,
    kelvin: float,
    spread_deg: float,
    grad_axis: str = "Y",
    grad_stops: Sequence[tuple[float, float]] | None = None,
    roll_deg: float = 0.0,
    visible_diffuse: bool = True,
    visible_glossy: bool = True,
    visible_transmission: bool = True,
    visible_camera: bool = False,
    exclude_objs: Sequence[Any] | None = None,
    include_only_objs: Sequence[Any] | None = None,
) -> Any:
    """Create a Cycles Area light with B_SPLINE Parametric gradient + Blackbody Kelvin."""
    ld = bpy_mod.data.lights.new(name, type="AREA")
    ld.shape = "RECTANGLE"
    ld.size = float(size_x)
    ld.size_y = float(size_y)
    ld.energy = float(energy)
    ld.spread = math.radians(float(spread_deg))

    nt = _ensure_nodes(ld, bpy_mod)
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputLight")
    em = nt.nodes.new("ShaderNodeEmission")
    _get_socket(em.inputs, "Strength").default_value = 1.0

    bb = nt.nodes.new("ShaderNodeBlackbody")
    _get_socket(bb.inputs, "Temperature").default_value = float(kelvin)

    if grad_stops is not None:
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.interpolation = "B_SPLINE"
        elems = ramp.color_ramp.elements
        while len(elems) > 2:
            elems.remove(elems[-1])
        elems[0].position = float(grad_stops[0][0])
        v0 = float(grad_stops[0][1])
        elems[0].color = (v0, v0, v0, 1.0)
        elems[1].position = float(grad_stops[-1][0])
        v1 = float(grad_stops[-1][1])
        elems[1].color = (v1, v1, v1, 1.0)
        for pos, val in grad_stops[1:-1]:
            elem = elems.new(float(pos))
            v = float(val)
            elem.color = (v, v, v, 1.0)

        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        _get_socket(mix.inputs, "Factor").default_value = 1.0

        nt.links.new(_get_socket(geo.outputs, "Parametric"), _get_socket(sep.inputs, "Vector"))
        axis_sock = "X" if grad_axis.upper() == "X" else "Y"
        nt.links.new(_get_socket(sep.outputs, axis_sock), _get_socket(ramp.inputs, "Fac"))
        nt.links.new(_get_socket(bb.outputs, "Color"), _get_socket(mix.inputs, "A"))
        nt.links.new(_get_socket(ramp.outputs, "Color"), _get_socket(mix.inputs, "B"))
        nt.links.new(_get_socket(mix.outputs, "Result"), _get_socket(em.inputs, "Color"))
    else:
        nt.links.new(_get_socket(bb.outputs, "Color"), _get_socket(em.inputs, "Color"))

    nt.links.new(_get_socket(em.outputs, "Emission"), _get_socket(out.inputs, "Surface"))

    obj = bpy_mod.data.objects.new(name, ld)
    obj.location = location
    obj.rotation_euler = _aim_euler(location, target, roll_deg=roll_deg)

    obj.visible_camera = bool(visible_camera)
    obj.visible_diffuse = bool(visible_diffuse)
    obj.visible_glossy = bool(visible_glossy)
    obj.visible_transmission = bool(visible_transmission)

    collection.objects.link(obj)

    if exclude_objs:
        _set_light_linking(bpy_mod, obj, exclude_objs, "EXCLUDE", f"LL_Excl_{name}")
    elif include_only_objs:
        _set_light_linking(bpy_mod, obj, include_only_objs, "INCLUDE", f"LL_Incl_{name}")

    return obj


def _get_or_create_diffuse_material(
    bpy_mod: Any,
    name: str,
    color: tuple[float, float, float, float],
    roughness: float,
) -> Any:
    mat = bpy_mod.data.materials.get(name) if hasattr(bpy_mod.data.materials, "get") else None
    if mat is None:
        mat = bpy_mod.data.materials.new(name)
        nt = _ensure_nodes(mat, bpy_mod)
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        diff = nt.nodes.new("ShaderNodeBsdfDiffuse")
        _get_socket(diff.inputs, "Color").default_value = color
        _get_socket(diff.inputs, "Roughness").default_value = float(roughness)
        nt.links.new(_get_socket(diff.outputs, "BSDF"), _get_socket(out.inputs, "Surface"))
    return mat


def _add_negative_fill_flag(
    bpy_mod: Any,
    collection: Any,
    name: str,
    location: tuple[float, float, float],
    target: tuple[float, float, float],
    *,
    width: float,
    height: float,
    visible_diffuse: bool = True,
    visible_glossy: bool = True,
    visible_shadow: bool = False,
) -> Any:
    """Matte pure-black negative-fill flag (invisible to camera, visible to glossy & diffuse)."""
    mat = _get_or_create_diffuse_material(
        bpy_mod, "ReelNegativeFillMat", (0.0, 0.0, 0.0, 1.0), 1.0
    )
    obj = _create_quad_object(
        bpy_mod,
        collection,
        name,
        location,
        _aim_euler(location, target),
        (float(width), float(height), 1.0),
        mat,
    )
    obj.visible_camera = False
    obj.visible_diffuse = bool(visible_diffuse)
    obj.visible_glossy = bool(visible_glossy)
    obj.visible_transmission = False
    obj.visible_shadow = bool(visible_shadow)
    return obj


def _add_white_reflector_card(
    bpy_mod: Any,
    collection: Any,
    name: str,
    location: tuple[float, float, float],
    target: tuple[float, float, float],
    *,
    width: float,
    height: float,
    albedo: float = 0.88,
) -> Any:
    """Matte white bounce reflector card (invisible to camera)."""
    mat = _get_or_create_diffuse_material(
        bpy_mod,
        f"ReelWhiteCard_{name}",
        (float(albedo), float(albedo), float(albedo), 1.0),
        0.85,
    )
    obj = _create_quad_object(
        bpy_mod,
        collection,
        name,
        location,
        _aim_euler(location, target),
        (float(width), float(height), 1.0),
        mat,
    )
    obj.visible_camera = False
    obj.visible_diffuse = True
    obj.visible_glossy = True
    obj.visible_transmission = False
    obj.visible_shadow = False
    return obj


def _add_gobo_slit_blockers(
    bpy_mod: Any,
    collection: Any,
    name_prefix: str,
    light_loc: tuple[float, float, float],
    target_loc: tuple[float, float, float],
    *,
    dist_from_light: float,
    slit_width: float,
    jaw_width: float,
    jaw_length: float,
    roll_deg: float,
) -> list[Any]:
    """Two shadow-only physical gobo jaws carving a crisp-soft diagonal architectural light slit."""
    mat = _get_or_create_diffuse_material(
        bpy_mod, "ReelGoboShadowMat", (0.0, 0.0, 0.0, 1.0), 1.0
    )
    direction = _v_norm(_v_sub(target_loc, light_loc))
    local_x = _aim_local_x(light_loc, target_loc, roll_deg=roll_deg)
    rot_euler = _aim_euler(light_loc, target_loc, roll_deg=roll_deg)
    center = _v_add(light_loc, _v_scale(direction, float(dist_from_light)))

    jaws = []
    for sign, tag in ((-1.0, "A"), (1.0, "B")):
        offset = _v_scale(local_x, sign * (float(slit_width) * 0.5 + float(jaw_width) * 0.5))
        jaw = _create_quad_object(
            bpy_mod,
            collection,
            f"{name_prefix}_{tag}",
            _v_add(center, offset),
            rot_euler,
            (float(jaw_width), float(jaw_length), 1.0),
            mat,
        )
        jaw.visible_camera = False
        jaw.visible_diffuse = False
        jaw.visible_glossy = False
        jaw.visible_transmission = False
        jaw.visible_shadow = True
        jaws.append(jaw)
    return jaws


# ---------------------------------------------------------------------------
# Family of Angles geometry + Compositor Glare guard
# ---------------------------------------------------------------------------

def _compute_screen_geometry(
    anchor: tuple[float, float, float],
    device_scale: float,
    x_sign: float,
    camera: Any,
    screen_objects: Sequence[Any],
) -> dict[str, tuple[float, float, float]]:
    """Derive screen center, normal, and exact Family of Angles reflection rays."""
    screen_center = _v_add(anchor, (0.0, 0.0, 0.29 * device_scale))
    normal = (0.0, -1.0, 0.0)
    right_axis = (1.0, 0.0, 0.0)
    up_axis = (0.0, 0.0, 1.0)

    primary = screen_objects[0] if screen_objects else None
    mesh = getattr(primary, "data", None)
    mw = getattr(primary, "matrix_world", None)
    verts = getattr(mesh, "vertices", None)
    polys = getattr(mesh, "polygons", None)
    if primary is not None and mw is not None and verts and len(verts) > 0 and mathutils is not None:
        world_verts = [mw @ v.co for v in verts]
        avg = sum(world_verts, mathutils.Vector()) / len(world_verts)
        screen_center = (float(avg.x), float(avg.y), float(avg.z))
        if polys and len(polys) > 0:
            n_acc = mathutils.Vector((0.0, 0.0, 0.0))
            m3 = mw.to_3x3()
            for poly in polys:
                n_acc += (m3 @ poly.normal).normalized()
            if n_acc.length > 1e-6:
                n_acc.normalize()
                if camera is not None:
                    to_cam = mathutils.Vector(_as_vec3(camera)) - avg
                    if n_acc.dot(to_cam) < 0:
                        n_acc = -n_acc
                elif n_acc.y > 0:
                    n_acc = -n_acc
                normal = (float(n_acc.x), float(n_acc.y), float(n_acc.z))
        r_vec = _v_sub((1.0, 0.0, 0.0), _v_scale(normal, normal[0]))
        if math.sqrt(_v_dot(r_vec, r_vec)) > 1e-5:
            right_axis = _v_norm(r_vec)
        u_vec = _v_norm(_v_cross(normal, right_axis))
        if u_vec[2] < 0:
            u_vec = _v_scale(u_vec, -1.0)
        up_axis = u_vec

    if camera is not None and hasattr(camera, "location"):
        cam_loc = _as_vec3(camera)
        view_c = _v_norm(_v_sub(screen_center, cam_loc))
        refl_center = _v_norm(_v_sub(view_c, _v_scale(normal, 2.0 * _v_dot(view_c, normal))))
        p_ul = _v_add(
            screen_center,
            _v_add(
                _v_scale(right_axis, -0.16 * device_scale * x_sign),
                _v_scale(up_axis, 0.10 * device_scale),
            ),
        )
        view_ul = _v_norm(_v_sub(p_ul, cam_loc))
        refl_ul = _v_norm(_v_sub(view_ul, _v_scale(normal, 2.0 * _v_dot(view_ul, normal))))
    else:
        refl_center = normal
        p_ul = _v_add(
            screen_center,
            _v_add(
                _v_scale(right_axis, -0.16 * device_scale * x_sign),
                _v_scale(up_axis, 0.10 * device_scale),
            ),
        )
        refl_ul = _v_norm(_v_add(normal, (-0.18 * x_sign, 0.0, 0.12)))

    return {
        "screen_center": screen_center,
        "normal": normal,
        "right_axis": right_axis,
        "up_axis": up_axis,
        "refl_center": refl_center,
        "p_ul": p_ul,
        "refl_ul": refl_ul,
    }


def _store_scene_prop(scene: Any, key: str, value: float) -> None:
    """Store a custom property on a Blender Scene (with attribute fallback for mocks)."""
    try:
        scene[key] = float(value)
        return
    except TypeError:
        pass
    try:
        setattr(scene, key, float(value))
    except (AttributeError, TypeError):
        pass


def _apply_object_transform(
    point: tuple[float, float, float],
    obj: Any,
) -> tuple[float, float, float]:
    """Transform a local-space 3D point into world space for a Blender object or mock."""
    mw = getattr(obj, "matrix_world", None)
    if mw is not None:
        if mathutils is not None:
            v = mw @ mathutils.Vector(point)
            return (float(v.x), float(v.y), float(v.z))
        try:
            v = mw @ point
            return (float(v[0]), float(v[1]), float(v[2]))
        except TypeError:
            pass
        if hasattr(mw, "__len__") and len(mw) >= 3:
            px, py, pz = point
            return (
                float(mw[0][0] * px + mw[0][1] * py + mw[0][2] * pz + mw[0][3]),
                float(mw[1][0] * px + mw[1][1] * py + mw[1][2] * pz + mw[1][3]),
                float(mw[2][0] * px + mw[2][1] * py + mw[2][2] * pz + mw[2][3]),
            )
    loc = _as_vec3(getattr(obj, "location", (0.0, 0.0, 0.0)))
    sx, sy, sz = _as_vec3(getattr(obj, "scale", (1.0, 1.0, 1.0)))
    return (loc[0] + point[0] * sx, loc[1] + point[1] * sy, loc[2] + point[2] * sz)


def _detect_backdrop_front_y(
    set_objects: Sequence[Any],
    anchor: tuple[float, float, float],
    device_scale: float,
) -> float | None:
    """Detect the front world-Y position of a close backdrop wall in `set_objects`.

    Filters for raised geometry behind the rig anchor (`y > anchor.y + 0.05 * scale`
    and `z > anchor.z + 0.35 * scale`), ignoring horizontal floors, slabs, and low
    plinths while handling wall planes, thick wall boxes, and curved cycloramas.
    """
    min_y_gate = anchor[1] + 0.05 * device_scale
    min_z_gate = anchor[2] + 0.35 * device_scale
    closest_front_y: float | None = None

    for obj in set_objects:
        if obj is None:
            continue
        candidate_y: float | None = None

        mesh = getattr(obj, "data", None)
        verts = getattr(mesh, "vertices", None)
        if verts is not None and len(verts) > 0:
            raised_ys: list[float] = []
            for v in verts:
                co = getattr(v, "co", v)
                _, wy, wz = _apply_object_transform(_as_vec3(co), obj)
                if wz > min_z_gate and wy > min_y_gate:
                    raised_ys.append(wy)
            if raised_ys:
                candidate_y = min(raised_ys)
        else:
            bbox = getattr(obj, "bound_box", None)
            if bbox is not None and len(bbox) > 0:
                corners = [_apply_object_transform(_as_vec3(c), obj) for c in bbox]
                obj_min_y = min(c[1] for c in corners)
                obj_max_z = max(c[2] for c in corners)
                if obj_min_y > min_y_gate and obj_max_z > min_z_gate:
                    candidate_y = obj_min_y
            else:
                loc = getattr(obj, "location", None)
                if loc is not None:
                    _, ly, lz = _as_vec3(loc)
                    dims = getattr(obj, "dimensions", None)
                    if dims is not None:
                        _, dy, dz = _as_vec3(dims)
                        obj_min_y = ly - 0.5 * abs(dy)
                        obj_max_z = lz + 0.5 * abs(dz)
                    else:
                        obj_min_y = ly
                        obj_max_z = lz
                    if obj_min_y > min_y_gate and obj_max_z > min_z_gate:
                        candidate_y = obj_min_y

        if candidate_y is not None:
            if closest_front_y is None or candidate_y < closest_front_y:
                closest_front_y = candidate_y

    return closest_front_y


def _clamp_backdrop_light_y(
    light_loc: tuple[float, float, float],
    light_tgt: tuple[float, float, float],
    *,
    eff_size_x: float,
    eff_size_y: float,
    roll_deg: float,
    backdrop_y: float,
    device_scale: float,
) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """Keep a backdrop area light (including its tilted quad extent) in front of `backdrop_y`."""
    fwd = _v_norm(_v_sub(light_tgt, light_loc))
    z_axis = _v_scale(fwd, -1.0)
    up_ref = (0.0, 0.0, 1.0) if abs(z_axis[2]) < 0.99 else (0.0, 1.0, 0.0)
    x_axis = _v_norm(_v_cross(up_ref, z_axis))
    y_axis = _v_norm(_v_cross(z_axis, x_axis))
    if abs(roll_deg) > 1e-6:
        c = math.cos(math.radians(roll_deg))
        s = math.sin(math.radians(roll_deg))
        rx = _v_add(_v_scale(x_axis, c), _v_scale(y_axis, s))
        ry = _v_add(_v_scale(x_axis, -s), _v_scale(y_axis, c))
        x_axis, y_axis = rx, ry
    half_y = 0.5 * eff_size_x * abs(x_axis[1]) + 0.5 * eff_size_y * abs(y_axis[1])
    clearance = max(0.10 * device_scale, half_y + 0.05 * device_scale)
    max_y = backdrop_y - clearance
    if light_loc[1] > max_y:
        dy = max_y - light_loc[1]
        return (
            (light_loc[0], max_y, light_loc[2]),
            (light_tgt[0], light_tgt[1] + dy, light_tgt[2]),
        )
    return light_loc, light_tgt


def _check_compositor_glare_threshold(scene: Any, min_threshold: float) -> list[Any]:
    """Ensure any existing CompositorNodeGlare stays strictly above camera screen emission."""
    tree = getattr(scene, "compositing_node_group", None)
    if tree is None:
        tree = getattr(scene, "node_tree", None)
    if tree is None:
        return []
    nodes = getattr(tree, "nodes", ())
    adjusted = []
    for node in nodes:
        if getattr(node, "bl_idname", "") != "CompositorNodeGlare" and getattr(node, "type", "") != "GLARE":
            continue
        inputs = getattr(node, "inputs", ())
        if _has_socket(inputs, "Threshold"):
            sock = _get_socket(inputs, "Threshold")
            if float(sock.default_value) < float(min_threshold):
                sock.default_value = float(min_threshold)
                adjusted.append(node)
        elif hasattr(node, "threshold"):
            if float(node.threshold) < float(min_threshold):
                node.threshold = float(min_threshold)
                adjusted.append(node)
    return adjusted


# ---------------------------------------------------------------------------
# Public Blender API: apply_lighting_profile & configure_screen_material
# ---------------------------------------------------------------------------

def apply_lighting_profile(
    scene: Any,
    profile_spec: str | dict[str, Any] | None,
    *,
    anchor: tuple[float, float, float] | Any = (0.0, 0.0, 0.0),
    device_scale: float = 1.0,
    camera: Any = None,
    screen_objects: Sequence[Any] | None = None,
    chassis_objects: Sequence[Any] | None = None,
    set_objects: Sequence[Any] | None = None,
    backdrop_y: float | None = None,
    polarity: str | None = None,
    world_tint: Sequence[float] | None = None,
    exposure_bias: float | None = None,
    side: str | None = None,
    rim: bool | float | None = None,
    clear_existing_lights: bool = False,
    update_compositor_glare: bool = True,
    _bpy: Any = None,
) -> dict[str, Any] | None:
    """Build and attach one of the 5 screen-on Cycles studio lighting rigs to `scene`.

    Passing `None`, `""`, `"none"`, or `{"profile": "none"}` leaves `scene`
    untouched and returns `None`.
    """
    resolved = resolve_lighting_profile(
        profile_spec,
        polarity=polarity,
        world_tint=world_tint,
        exposure_bias=exposure_bias,
        side=side,
        rim=rim,
    )
    if resolved is None:
        return None

    scale = _validate_finite_number(device_scale, "device_scale", 1e-4, 1000.0)
    bpy_mod = _bpy if _bpy is not None else bpy
    if bpy_mod is None:
        raise RuntimeError(
            "Blender bpy module is required to apply a lighting profile to a scene"
        )

    anchor_v = _as_vec3(anchor)
    x_sign = float(resolved["x_sign"])
    energy_scale = scale * scale  # inverse-square photometric preservation
    rim_scale = float(resolved["rim"])
    is_dark = resolved["polarity"] == "dark"

    def pt(x: float, y: float, z: float) -> tuple[float, float, float]:
        return (
            anchor_v[0] + x * x_sign * scale,
            anchor_v[1] + y * scale,
            anchor_v[2] + z * scale,
        )

    if clear_existing_lights:
        for obj in list(getattr(scene, "objects", ())):
            if getattr(obj, "type", None) == "LIGHT":
                bpy_mod.data.objects.remove(obj, do_unlink=True)

    view_settings = getattr(scene, "view_settings", None)
    if view_settings is not None and hasattr(view_settings, "exposure"):
        view_settings.exposure = float(resolved["exposure"])

    world = _set_world(
        bpy_mod,
        scene,
        resolved["world_rgb"],
        resolved["world_strength"],
        name=f"ReelLightingWorld_{resolved['slug']}",
    )

    rig_col = _ensure_rig_collection(bpy_mod, scene, f"ReelLighting_{resolved['slug']}")
    active_cam = camera if camera is not None else getattr(scene, "camera", None)
    screens = [o for o in (screen_objects or ()) if o is not None]
    chassis = [o for o in (chassis_objects or ()) if o is not None]
    sets = [o for o in (set_objects or ()) if o is not None]
    if backdrop_y is not None:
        effective_backdrop_y: float | None = _validate_finite_number(
            backdrop_y, "backdrop_y", -1e6, 1e6
        )
    else:
        effective_backdrop_y = _detect_backdrop_front_y(sets, anchor_v, scale)
    geom = _compute_screen_geometry(anchor_v, scale, x_sign, active_cam, screens)

    lights: list[Any] = []
    flags: list[Any] = []
    reflectors: list[Any] = []
    gobos: list[Any] = []

    def add_light(
        name: str,
        loc: tuple[float, float, float],
        tgt: tuple[float, float, float],
        *,
        size_x: float,
        size_y: float,
        energy: float,
        kelvin: float,
        spread_deg: float,
        grad_axis: str = "Y",
        grad_stops: Sequence[tuple[float, float]] | None = None,
        roll_deg: float = 0.0,
        visible_diffuse: bool = True,
        visible_glossy: bool = True,
        visible_transmission: bool = True,
        exclude_objs: Sequence[Any] | None = None,
        include_only_objs: Sequence[Any] | None = None,
        role: str = "key",
        raw_coords: bool = False,
    ) -> Any:
        eff_energy = float(energy) * energy_scale
        if role in ("rim", "sweep"):
            if rim_scale <= 0.0:
                return None
            eff_energy *= rim_scale
        light_loc = loc if raw_coords else pt(*loc)
        light_tgt = tgt if raw_coords else pt(*tgt)
        eff_size_x = size_x * scale
        eff_size_y = size_y * scale
        eff_roll = roll_deg * x_sign
        if role == "backdrop" and effective_backdrop_y is not None:
            light_loc, light_tgt = _clamp_backdrop_light_y(
                light_loc,
                light_tgt,
                eff_size_x=eff_size_x,
                eff_size_y=eff_size_y,
                roll_deg=eff_roll,
                backdrop_y=effective_backdrop_y,
                device_scale=scale,
            )
        obj = _add_gradient_area_light(
            bpy_mod,
            rig_col,
            name,
            light_loc,
            light_tgt,
            size_x=eff_size_x,
            size_y=eff_size_y,
            energy=eff_energy,
            kelvin=kelvin,
            spread_deg=spread_deg,
            grad_axis=grad_axis,
            grad_stops=grad_stops,
            roll_deg=eff_roll,
            visible_diffuse=visible_diffuse,
            visible_glossy=visible_glossy,
            visible_transmission=visible_transmission,
            exclude_objs=exclude_objs,
            include_only_objs=include_only_objs,
        )
        lights.append(obj)
        return obj

    def add_flag(
        name: str,
        loc: tuple[float, float, float],
        tgt: tuple[float, float, float],
        *,
        width: float,
        height: float,
        visible_diffuse: bool = True,
        visible_glossy: bool = True,
        visible_shadow: bool = False,
        raw_coords: bool = False,
    ) -> Any:
        flag_loc = loc if raw_coords else pt(*loc)
        flag_tgt = tgt if raw_coords else pt(*tgt)
        obj = _add_negative_fill_flag(
            bpy_mod,
            rig_col,
            name,
            flag_loc,
            flag_tgt,
            width=width * scale,
            height=height * scale,
            visible_diffuse=visible_diffuse,
            visible_glossy=visible_glossy,
            visible_shadow=visible_shadow,
        )
        flags.append(obj)
        return obj

    def add_reflector(
        name: str,
        loc: tuple[float, float, float],
        tgt: tuple[float, float, float],
        *,
        width: float,
        height: float,
        albedo: float = 0.88,
    ) -> Any:
        obj = _add_white_reflector_card(
            bpy_mod,
            rig_col,
            name,
            pt(*loc),
            pt(*tgt),
            width=width * scale,
            height=height * scale,
            albedo=albedo,
        )
        reflectors.append(obj)
        return obj

    slug = resolved["slug"]
    excl_screen = screens if screens else None

    if slug == "layered-gradient-scrim":
        # 1. Overhead gradient scrim
        add_light(
            "ScrimOverhead",
            (0.0, 0.16, 1.32),
            (0.0, 0.05, 0.25),
            size_x=1.80,
            size_y=1.10,
            energy=16.0 if is_dark else 9.0,
            kelvin=5600.0,
            spread_deg=84.0 if is_dark else 72.0,
            grad_axis="Y",
            grad_stops=((0.0, 0.05), (0.38, 1.0), (0.76, 0.38), (1.0, 0.04)),
            exclude_objs=excl_screen,
            role="key",
        )
        # 2. Primary side strip gradient (+95 deg)
        add_light(
            "StripRight",
            (1.05, 0.08, 0.44),
            (0.18, 0.0, 0.28),
            size_x=0.20,
            size_y=0.90,
            energy=18.0 if is_dark else 10.5,
            kelvin=5850.0,
            spread_deg=54.0,
            grad_axis="Y",
            grad_stops=((0.0, 0.08), (0.65, 1.0), (1.0, 0.32)),
            exclude_objs=excl_screen,
            role="rim",
        )
        # 3. Secondary side strip gradient (-95 deg)
        add_light(
            "StripLeft",
            (-1.05, 0.08, 0.40),
            (-0.18, 0.0, 0.28),
            size_x=0.22,
            size_y=0.88,
            energy=8.5 if is_dark else 4.8,
            kelvin=5250.0,
            spread_deg=56.0,
            grad_axis="Y",
            grad_stops=((0.0, 0.10), (0.60, 1.0), (1.0, 0.22)),
            exclude_objs=excl_screen,
            role="rim",
        )
        # 4. Sculptural backdrop gradient graze
        add_light(
            "WallSoftGraze",
            (-0.45, 0.72, 1.38),
            (-0.50, 1.35, 0.42),
            size_x=1.85,
            size_y=0.40,
            energy=18.0 if is_dark else 6.8,
            kelvin=5500.0,
            spread_deg=60.0,
            grad_axis="Y",
            grad_stops=((0.0, 0.04), (0.45, 1.0), (1.0, 0.08)),
            exclude_objs=excl_screen,
            role="backdrop",
        )
        # 5. Frontal negative fill in exact Family of Angles (+ flank card on light)
        foa_loc = _v_add(geom["screen_center"], _v_scale(geom["refl_center"], 2.1 * scale))
        add_flag(
            "NegFill_FOA",
            foa_loc,
            geom["screen_center"],
            width=2.8,
            height=2.2,
            raw_coords=True,
        )
        if not is_dark:
            add_flag(
                "NegFill_RightEdge",
                (0.68, -0.32, 0.32),
                (0.28, -0.02, 0.30),
                width=0.36,
                height=0.75,
            )
        # 6. Ultra-subtle diagonal glass sweep via INCLUDE Light Linking on all screens
        if screens:
            sweep_loc = _v_add(geom["p_ul"], _v_scale(geom["refl_ul"], 1.45 * scale))
            add_light(
                "GlassSweepDiag",
                sweep_loc,
                geom["p_ul"],
                size_x=0.34,
                size_y=1.10,
                energy=0.14 if is_dark else 0.16,
                kelvin=6100.0,
                spread_deg=62.0,
                grad_axis="X",
                grad_stops=((0.0, 0.0), (0.35, 0.45), (0.55, 1.0), (0.85, 0.18), (1.0, 0.0)),
                roll_deg=32.0,
                visible_diffuse=False,
                visible_glossy=True,
                visible_transmission=False,
                include_only_objs=screens,
                role="sweep",
                raw_coords=True,
            )

    elif slug == "darkfield-rim-hero":
        floor_objs = [sets[0]] if sets else []
        excl_rim = screens + floor_objs
        excl_rim_arg = excl_rim if excl_rim else None

        # 1. Right-rear tight rim strip (+120 deg, 6200K cool metallic rim)
        add_light(
            "RimRight120",
            (0.90, 0.54, 0.46),
            (0.26, 0.0, 0.30),
            size_x=0.08,
            size_y=0.84,
            energy=32.0,
            kelvin=6200.0,
            spread_deg=36.0,
            grad_axis="Y",
            grad_stops=((0.0, 0.12), (0.55, 1.0), (1.0, 0.20)),
            exclude_objs=excl_rim_arg,
            role="rim",
        )
        # 2. Left-rear tight rim strip (-120 deg, 5000K warm counterpoint)
        add_light(
            "RimLeft120",
            (-0.90, 0.54, 0.44),
            (-0.26, 0.0, 0.30),
            size_x=0.08,
            size_y=0.84,
            energy=22.0,
            kelvin=5000.0,
            spread_deg=36.0,
            grad_axis="Y",
            grad_stops=((0.0, 0.10), (0.55, 1.0), (1.0, 0.18)),
            exclude_objs=excl_rim_arg,
            role="rim",
        )
        # 3. Zenithal rear grazing blade
        add_light(
            "ZenithalRearBlade",
            (0.0, 0.42, 0.92),
            (0.0, -0.02, 0.46),
            size_x=0.86,
            size_y=0.06,
            energy=20.0,
            kelvin=5800.0,
            spread_deg=30.0,
            grad_axis="X",
            grad_stops=((0.0, 0.15), (0.50, 1.0), (1.0, 0.15)),
            exclude_objs=excl_rim_arg,
            role="rim",
        )
        # 4. Faint crown separation halo on back wall
        add_light(
            "DarkfieldSilhouetteHalo",
            (-0.38, 0.52, 0.42),
            (-0.50, 1.35, 0.34),
            size_x=0.55,
            size_y=0.38,
            energy=2.2,
            kelvin=6000.0,
            spread_deg=48.0,
            grad_axis="X",
            grad_stops=((0.0, 0.0), (0.5, 1.0), (1.0, 0.0)),
            exclude_objs=excl_screen,
            role="backdrop",
        )
        # 5. Subtle floor rim accent behind stand
        add_light(
            "DarkfieldFloorAccent",
            (0.0, 0.35, 0.55),
            (0.0, -0.05, 0.0),
            size_x=0.65,
            size_y=0.14,
            energy=1.6,
            kelvin=6000.0,
            spread_deg=42.0,
            grad_axis="X",
            grad_stops=((0.0, 0.0), (0.5, 1.0), (1.0, 0.0)),
            include_only_objs=floor_objs if floor_objs else None,
            exclude_objs=None if floor_objs else excl_screen,
            role="accent",
        )
        # 6. Wrap-around negative fill
        foa_loc = _v_add(geom["screen_center"], _v_scale(geom["refl_center"], 2.0 * scale))
        add_flag(
            "NegFill_FOA",
            foa_loc,
            geom["screen_center"],
            width=3.0,
            height=2.4,
            raw_coords=True,
        )
        add_flag(
            "NegFill_FrontR",
            (1.35, -1.20, 0.45),
            (0.0, 0.0, 0.30),
            width=1.8,
            height=1.6,
        )

    elif slug == "swiss-industrial-tabletop":
        # 1. Giant high-key overhead softbox (EXCLUDE Light Linking on screen glass)
        add_light(
            "SwissOverheadSoftbox",
            (-0.10, 0.28, 1.65),
            (-0.10, 0.28, 0.0),
            size_x=3.5,
            size_y=3.1,
            energy=95.0,
            kelvin=5500.0,
            spread_deg=122.0,
            grad_axis="X",
            grad_stops=((0.0, 0.78), (0.5, 1.0), (1.0, 0.78)),
            exclude_objs=excl_screen,
            role="key",
        )
        # 2. Broad soft high-key side fills + matte white reflector cards
        add_light(
            "SwissSideFillL",
            (-2.30, 0.15, 0.72),
            (0.0, 0.20, 0.25),
            size_x=1.8,
            size_y=1.4,
            energy=34.0,
            kelvin=5600.0,
            spread_deg=118.0,
            grad_stops=None,
            exclude_objs=excl_screen,
            role="fill",
        )
        add_light(
            "SwissSideFillR",
            (2.30, 0.15, 0.72),
            (0.0, 0.20, 0.25),
            size_x=1.8,
            size_y=1.4,
            energy=30.0,
            kelvin=5600.0,
            spread_deg=118.0,
            grad_stops=None,
            exclude_objs=excl_screen,
            role="fill",
        )
        add_reflector("WhiteBounceL", (-1.85, -0.45, 0.55), (0.0, 0.0, 0.25), width=1.6, height=1.2, albedo=0.88)
        add_reflector("WhiteBounceR", (1.85, -0.45, 0.55), (0.0, 0.0, 0.25), width=1.6, height=1.2, albedo=0.88)
        # 3. Close bright-field black cards drawing crisp dark contours along metal edges
        add_flag(
            "BrightFieldBlackR",
            (0.50, -0.22, 0.30),
            (0.28, -0.02, 0.30),
            width=0.42,
            height=0.76,
            visible_diffuse=True,
            visible_glossy=True,
            visible_shadow=False,
        )
        add_flag(
            "BrightFieldBlackL",
            (-0.50, -0.22, 0.30),
            (-0.28, -0.02, 0.30),
            width=0.42,
            height=0.76,
            visible_diffuse=True,
            visible_glossy=True,
            visible_shadow=False,
        )
        add_flag(
            "BrightFieldBlackTop",
            (0.0, -0.35, 0.82),
            (0.0, -0.02, 0.47),
            width=0.90,
            height=0.22,
            visible_diffuse=False,
            visible_glossy=True,
            visible_shadow=False,
        )
        foa_loc = _v_add(geom["screen_center"], _v_scale(geom["refl_center"], 2.1 * scale))
        add_flag(
            "NegFill_FOA",
            foa_loc,
            geom["screen_center"],
            width=3.0,
            height=2.4,
            raw_coords=True,
        )

    elif slug == "architectural-chiaroscuro":
        # 1. Warm 4050K diagonal architectural sun slit + physical shadow-only gobo jaws
        slit_loc = pt(-1.55, -0.85, 2.45)
        slit_tgt = pt(-0.30, 1.20, 0.28)
        add_light(
            "ChiaroscuroWarmSlit",
            slit_loc,
            slit_tgt,
            size_x=0.06,
            size_y=0.06,
            energy=115.0 if is_dark else 42.0,
            kelvin=4050.0,
            spread_deg=44.0,
            grad_stops=None,
            exclude_objs=excl_screen,
            role="key",
            raw_coords=True,
        )
        gobos.extend(
            _add_gobo_slit_blockers(
                bpy_mod,
                rig_col,
                "SlitGobo",
                slit_loc,
                slit_tgt,
                dist_from_light=0.35 * scale,
                slit_width=0.052 * scale,
                jaw_width=6.0 * scale,
                jaw_length=6.0 * scale,
                roll_deg=-104.0 * x_sign,
            )
        )
        # 2. Discreet cool 6000K top scrim (spread 45 deg) reading chassis inside shadow pocket
        add_light(
            "CoolTopScrim",
            (0.02, 0.02, 1.06),
            (0.0, -0.02, 0.36),
            size_x=0.80,
            size_y=0.30,
            energy=8.0 if is_dark else 3.2,
            kelvin=6000.0,
            spread_deg=45.0,
            grad_axis="Y",
            grad_stops=((0.0, 0.05), (0.50, 1.0), (1.0, 0.12)),
            exclude_objs=excl_screen,
            role="rim",
        )
        # 3. Family of Angles + opposite shadow negative fill
        foa_loc = _v_add(geom["screen_center"], _v_scale(geom["refl_center"], 2.0 * scale))
        add_flag(
            "NegFill_FOA",
            foa_loc,
            geom["screen_center"],
            width=2.8,
            height=2.2,
            raw_coords=True,
        )
        add_flag(
            "NegFill_RightShadow",
            (0.95, -0.25, 0.36),
            (0.20, 0.0, 0.28),
            width=0.85,
            height=1.20,
        )

    elif slug == "north-window-editorial":
        # 1. Large soft north-facing lateral window (-95 deg, 5800K) with progressive falloff
        add_light(
            "NorthWindowLeft",
            (-1.85, -0.42, 0.84),
            (-0.72, 0.72, 0.22),
            size_x=1.55,
            size_y=1.35,
            energy=52.0 if is_dark else 26.0,
            kelvin=5800.0,
            spread_deg=72.0,
            grad_axis="X",
            grad_stops=((0.0, 1.0), (0.55, 0.75), (1.0, 0.12)),
            exclude_objs=excl_screen,
            role="key",
        )
        # 2. Gentle warm opposite room bounce (4350K)
        add_light(
            "WarmRoomBounceRight",
            (2.20, -0.15, 0.55),
            (0.0, 0.10, 0.26),
            size_x=1.6,
            size_y=1.1,
            energy=4.0 if is_dark else 2.2,
            kelvin=4350.0,
            spread_deg=105.0,
            grad_axis="Y",
            grad_stops=((0.0, 0.25), (0.5, 1.0), (1.0, 0.25)),
            exclude_objs=excl_screen,
            role="fill",
        )
        # 3. Camera-side negative fill flag
        foa_loc = _v_add(geom["screen_center"], _v_scale(geom["refl_center"], 2.1 * scale))
        add_flag(
            "NegFill_Camera",
            foa_loc,
            geom["screen_center"],
            width=2.8,
            height=2.2,
            raw_coords=True,
        )

    _store_scene_prop(scene, SCREEN_CAM_EMISSION_SCENE_KEY, resolved["cam_emission"])

    adjusted_glare: list[Any] = []
    if update_compositor_glare:
        min_glare_threshold = max(
            float(resolved["glare_threshold"]),
            MIN_GLARE_THRESHOLD_MULTIPLIER * float(resolved["cam_emission"]),
        )
        adjusted_glare = _check_compositor_glare_threshold(scene, min_glare_threshold)

    result = copy.deepcopy(resolved)
    result.update(
        {
            "anchor": anchor_v,
            "device_scale": scale,
            "backdrop_y": effective_backdrop_y,
            "collection": rig_col,
            "world": world,
            "lights": lights,
            "flags": flags,
            "reflectors": reflectors,
            "gobos": gobos,
            "screen_objects": screens,
            "chassis_objects": chassis,
            "set_objects": sets,
            "adjusted_glare_nodes": adjusted_glare,
        }
    )
    return result


def configure_screen_material(
    material_or_obj: Any,
    profile_or_exposure: str | dict[str, Any] | float | None = None,
    *,
    scene: Any = None,
    image: Any = None,
    image_path: str | Path | None = None,
    exposure: float | None = None,
    polarity: str | None = None,
    exposure_bias: float | None = None,
    target_cam_emission: float | None = None,
    screen_spill: float | None = None,
    coat_ior: float | None = None,
    coat_roughness: float | None = None,
    _bpy: Any = None,
) -> dict[str, Any]:
    """Configure a physical AR-coated screen shader with Light Path camera/spill split.

    - Principled BSDF: Base Color=(0.004, 0.004, 0.004, 1.0), Roughness=0.08,
      Specular IOR Level=0.0, Coat Weight=1.0, Coat IOR=1.35, Coat Roughness=0.012.
    - Light Path (`Is Camera Ray`) -> Mix (FLOAT) splits:
      * Camera ray: `target_cam_emission * 2**(-exposure)` for crisp AgX UI whites.
      * Non-camera ray: `screen_spill * 2**(-exposure)` for physical colored UI spill.

    Preserves an existing `ShaderNodeTexImage` image (including video/image-sequence
    UI captures) when neither `image` nor `image_path` is passed.
    """
    bpy_mod = _bpy if _bpy is not None else bpy
    if bpy_mod is None:
        raise RuntimeError(
            "Blender bpy module is required to configure a screen material"
        )

    defaults = _load_catalog_raw().get("screenDefaults", {})
    resolved_exposure = 0.0
    resolved_target_em = float(defaults.get("targetCamEmission", 2.18))
    resolved_spill = 8.0
    resolved_coat_ior = float(defaults.get("coatIor", 1.35))
    resolved_coat_rough = float(defaults.get("coatRoughness", 0.012))

    if isinstance(profile_or_exposure, dict) and "cam_emission" in profile_or_exposure:
        resolved_exposure = float(profile_or_exposure["exposure"])
        resolved_target_em = float(profile_or_exposure.get("target_cam_emission", resolved_target_em))
        resolved_spill = float(profile_or_exposure.get("screen_spill", resolved_spill))
        resolved_coat_ior = float(profile_or_exposure.get("coat_ior", resolved_coat_ior))
        resolved_coat_rough = float(profile_or_exposure.get("coat_roughness", resolved_coat_rough))
    elif isinstance(profile_or_exposure, (str, dict)):
        resolved = resolve_lighting_profile(
            profile_or_exposure, polarity=polarity, exposure_bias=exposure_bias
        )
        if resolved is not None:
            resolved_exposure = float(resolved["exposure"])
            resolved_target_em = float(resolved["target_cam_emission"])
            resolved_spill = float(resolved["screen_spill"])
            resolved_coat_ior = float(resolved["coat_ior"])
            resolved_coat_rough = float(resolved["coat_roughness"])
    elif isinstance(profile_or_exposure, (int, float)) and not isinstance(profile_or_exposure, bool):
        resolved_exposure = float(profile_or_exposure)

    if exposure is not None:
        resolved_exposure = float(exposure)
    if target_cam_emission is not None:
        resolved_target_em = float(target_cam_emission)
    if screen_spill is not None:
        resolved_spill = float(screen_spill)
    if coat_ior is not None:
        resolved_coat_ior = float(coat_ior)
    if coat_roughness is not None:
        resolved_coat_rough = float(coat_roughness)

    cam_emission = compute_screen_emission(resolved_target_em, resolved_exposure)
    spill_emission = compute_screen_emission(resolved_spill, resolved_exposure)

    # Accept either a Material directly or a Blender Object holding materials.
    if hasattr(material_or_obj, "node_tree"):
        mat = material_or_obj
    else:
        obj = material_or_obj
        mat = getattr(obj, "active_material", None)
        if mat is None:
            mats = getattr(getattr(obj, "data", None), "materials", None)
            if mats and len(mats) > 0:
                mat = mats[0]
        if mat is None:
            mat = bpy_mod.data.materials.new("ReelScreenAR")
            mats = getattr(getattr(obj, "data", None), "materials", None)
            if mats is not None:
                mats.append(mat)

    nt = _ensure_nodes(mat, bpy_mod)

    # Preserve existing image/sequence texture if caller did not supply a replacement.
    existing_image = None
    existing_source = None
    existing_frame_duration = None
    existing_frame_start = None
    existing_frame_offset = None
    existing_use_auto_refresh = None
    for node in getattr(nt, "nodes", ()):
        if getattr(node, "bl_idname", "") == "ShaderNodeTexImage" or getattr(node, "type", "") == "TEX_IMAGE":
            existing_image = getattr(node, "image", None)
            img_user = getattr(node, "image_user", None)
            if img_user is not None:
                existing_frame_duration = getattr(img_user, "frame_duration", None)
                existing_frame_start = getattr(img_user, "frame_start", None)
                existing_frame_offset = getattr(img_user, "frame_offset", None)
                existing_use_auto_refresh = getattr(img_user, "use_auto_refresh", None)
            if existing_image is not None:
                existing_source = getattr(existing_image, "source", None)
                break

    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")

    base_color = tuple(float(c) for c in defaults.get("baseColor", (0.004, 0.004, 0.004, 1.0)))
    _get_socket(bsdf.inputs, "Base Color").default_value = base_color
    _get_socket(bsdf.inputs, "Roughness").default_value = float(defaults.get("roughness", 0.08))
    if _has_socket(bsdf.inputs, "Specular IOR Level"):
        _get_socket(bsdf.inputs, "Specular IOR Level").default_value = float(
            defaults.get("specularIorLevel", 0.0)
        )
    if _has_socket(bsdf.inputs, "Coat Weight"):
        _get_socket(bsdf.inputs, "Coat Weight").default_value = float(
            defaults.get("coatWeight", 1.0)
        )
    if _has_socket(bsdf.inputs, "Coat IOR"):
        _get_socket(bsdf.inputs, "Coat IOR").default_value = resolved_coat_ior
    if _has_socket(bsdf.inputs, "Coat Roughness"):
        _get_socket(bsdf.inputs, "Coat Roughness").default_value = resolved_coat_rough

    lp = nt.nodes.new("ShaderNodeLightPath")
    mix_em = nt.nodes.new("ShaderNodeMix")
    mix_em.data_type = "FLOAT"
    _get_socket(mix_em.inputs, "A").default_value = spill_emission
    _get_socket(mix_em.inputs, "B").default_value = cam_emission

    nt.links.new(_get_socket(lp.outputs, "Is Camera Ray"), _get_socket(mix_em.inputs, "Factor"))
    nt.links.new(_get_socket(mix_em.outputs, "Result"), _get_socket(bsdf.inputs, "Emission Strength"))

    chosen_image = image
    if chosen_image is None and image_path is not None:
        chosen_image = bpy_mod.data.images.load(str(image_path), check_existing=True)
        cs = getattr(chosen_image, "colorspace_settings", None)
        if cs is not None and hasattr(cs, "name"):
            cs.name = "sRGB"
    elif chosen_image is None:
        chosen_image = existing_image

    tex = nt.nodes.new("ShaderNodeTexImage")
    if chosen_image is not None:
        tex.image = chosen_image
        if existing_source is not None and chosen_image is existing_image and hasattr(chosen_image, "source"):
            chosen_image.source = existing_source
        img_user = getattr(tex, "image_user", None)
        if img_user is not None and chosen_image is existing_image:
            if existing_frame_duration is not None:
                img_user.frame_duration = existing_frame_duration
            if existing_frame_start is not None:
                img_user.frame_start = existing_frame_start
            if existing_frame_offset is not None:
                img_user.frame_offset = existing_frame_offset
            if existing_use_auto_refresh is not None:
                img_user.use_auto_refresh = existing_use_auto_refresh
    if hasattr(tex, "extension"):
        tex.extension = "CLIP"

    nt.links.new(_get_socket(tex.outputs, "Color"), _get_socket(bsdf.inputs, "Emission Color"))
    nt.links.new(_get_socket(bsdf.outputs, "BSDF"), _get_socket(out.inputs, "Surface"))

    if scene is not None:
        _store_scene_prop(scene, SCREEN_CAM_EMISSION_SCENE_KEY, cam_emission)
        _check_compositor_glare_threshold(
            scene, MIN_GLARE_THRESHOLD_MULTIPLIER * cam_emission
        )

    return {
        "material": mat,
        "exposure": resolved_exposure,
        "target_cam_emission": resolved_target_em,
        "screen_spill": resolved_spill,
        "cam_emission": cam_emission,
        "spill_emission": spill_emission,
        "coat_ior": resolved_coat_ior,
        "coat_roughness": resolved_coat_rough,
    }
