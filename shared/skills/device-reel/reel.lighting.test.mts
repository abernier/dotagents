import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { UsageError } from "./reel.cli.mts";
import {
  lightingProfileSlugs,
  loadLightingProfiles,
  resolveLightingProfile,
  validateLightingField,
} from "./reel.lighting.mts";

const skill = dirname(fileURLToPath(import.meta.url));
const lightingJsonPath = join(skill, "lighting.json");
const lightingPyPath = join(skill, "reel.lighting.py");
const cameraPyPath = join(skill, "reel.camera.py");

/**
 * Finds a working python3 binary, preferring Homebrew/system binaries over
 * unconfigured version-manager shims.
 */
function findPython3(): string | undefined {
  for (const candidate of [
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3",
    "/usr/bin/python3",
    "python3",
  ]) {
    if (candidate.startsWith("/") && !existsSync(candidate)) continue;
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (probe.status === 0) return candidate;
  }
  return undefined;
}

const python3 = findPython3();

test("lighting.json defines schemaVersion 1 with the 5 screen-on lighting profiles", () => {
  const catalog = JSON.parse(readFileSync(lightingJsonPath, "utf8"));
  assert.equal(catalog.schemaVersion, 1);
  assert.equal(catalog.referenceDeviceWidthM, 0.623);
  assert.equal(catalog.screenDefaults.coatIor, 1.35);
  assert.equal(catalog.screenDefaults.coatRoughness, 0.012);

  const expectedSlugs = [
    "layered-gradient-scrim",
    "darkfield-rim-hero",
    "swiss-industrial-tabletop",
    "architectural-chiaroscuro",
    "north-window-editorial",
  ];
  assert.deepEqual(Object.keys(catalog.profiles), expectedSlugs);
  assert.deepEqual(lightingProfileSlugs(), expectedSlugs);

  const profiles = loadLightingProfiles();
  assert.equal(profiles["layered-gradient-scrim"].polarity, "any");
  assert.equal(profiles["darkfield-rim-hero"].polarity, "dark");
  assert.equal(profiles["swiss-industrial-tabletop"].polarity, "light");
  assert.equal(profiles["architectural-chiaroscuro"].polarity, "any");
  assert.equal(profiles["north-window-editorial"].polarity, "any");

  assert.equal(profiles["darkfield-rim-hero"].modes.dark?.screenSpill, 18.0);
  assert.equal(
    profiles["swiss-industrial-tabletop"].modes.light?.screenSpill,
    0.8,
  );
  assert.equal(profiles["layered-gradient-scrim"].modes.dark?.exposure, 0.25);
  assert.equal(profiles["layered-gradient-scrim"].modes.light?.exposure, -0.02);
});

test("resolveLightingProfile handles strings, objects, none/empty, and rejects malformed specs", () => {
  assert.equal(resolveLightingProfile(undefined), null);
  assert.equal(resolveLightingProfile(null), null);
  assert.equal(resolveLightingProfile(""), null);
  assert.equal(resolveLightingProfile("none"), null);
  assert.equal(resolveLightingProfile("  NONE "), null);
  assert.equal(resolveLightingProfile({ profile: "none" }), null);

  const fromSlug = resolveLightingProfile("darkfield-rim-hero");
  assert.ok(fromSlug);
  assert.equal(fromSlug.profile.slug, "darkfield-rim-hero");
  assert.equal(fromSlug.side, "right");
  assert.equal(fromSlug.exposureBias, 0);
  assert.equal(fromSlug.rim, 1);

  const fromObj = resolveLightingProfile({
    profile: "north-window-editorial",
    side: "right",
    exposure_bias: -0.25,
    rim: false,
  });
  assert.ok(fromObj);
  assert.equal(fromObj.profile.slug, "north-window-editorial");
  assert.equal(fromObj.side, "right");
  assert.equal(fromObj.exposureBias, -0.25);
  assert.equal(fromObj.rim, 0);

  const numericRim = resolveLightingProfile({
    profile: "layered-gradient-scrim",
    rim: 1.5,
  });
  assert.ok(numericRim);
  assert.equal(numericRim.rim, 1.5);

  assert.throws(
    () => resolveLightingProfile("neon-disco"),
    (error: unknown) =>
      error instanceof UsageError &&
      /unknown profile neon-disco/.test(error.message) &&
      /layered-gradient-scrim/.test(error.message),
  );

  assert.deepEqual(
    validateLightingField({
      profile: "layered-gradient-scrim",
      side: "top",
      exposure_bias: 9,
      rim: -1,
      bogus: true,
    }).length,
    4,
  );
});

test(
  "reel.lighting.py resolves profiles, validates polarity, computes exposure math, and runs on Blender 5.x and 4.x mocks",
  { skip: !python3 && "python3 is not installed" },
  () => {
    const script = `
import importlib.util
import math
from types import SimpleNamespace

spec = importlib.util.spec_from_file_location("reel_lighting", ${JSON.stringify(lightingPyPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# 1. Pure-Python catalog loading & resolution (no bpy required)
expected_slugs = [
    "layered-gradient-scrim",
    "darkfield-rim-hero",
    "swiss-industrial-tabletop",
    "architectural-chiaroscuro",
    "north-window-editorial",
]
assert mod.list_lighting_profiles() == expected_slugs
profiles = mod.load_lighting_profiles()
assert set(profiles.keys()) == set(expected_slugs)
assert mod.resolve_lighting_profile(None) is None
assert mod.resolve_lighting_profile("") is None
assert mod.resolve_lighting_profile("none") is None
assert mod.resolve_lighting_profile({"profile": "none"}) is None

# Polarity validation
dark_only = mod.resolve_lighting_profile("darkfield-rim-hero")
assert dark_only["polarity"] == "dark"
light_only = mod.resolve_lighting_profile("swiss-industrial-tabletop")
assert light_only["polarity"] == "light"

for bad_slug, bad_pol in (
    ("darkfield-rim-hero", "light"),
    ("swiss-industrial-tabletop", "dark"),
):
    try:
        mod.resolve_lighting_profile(bad_slug, polarity=bad_pol)
        raise AssertionError(f"expected ValueError for {bad_slug} with {bad_pol}")
    except ValueError as err:
        assert "requires polarity" in str(err)

try:
    mod.resolve_lighting_profile("unknown-rig")
    raise AssertionError("expected ValueError for unknown slug")
except ValueError as err:
    assert "layered-gradient-scrim" in str(err)

# Exposure bias & 2**(-exposure) emission auto-compensation
r0 = mod.resolve_lighting_profile("layered-gradient-scrim", polarity="dark")
r1 = mod.resolve_lighting_profile(
    {"profile": "layered-gradient-scrim", "side": "left", "exposure_bias": 1.0, "rim": 0.5},
    polarity="dark",
    world_tint=(0.05, 0.06, 0.07),
)
assert math.isclose(r0["exposure"], 0.25, rel_tol=1e-6)
assert math.isclose(r1["exposure"], 1.25, rel_tol=1e-6)
assert math.isclose(r1["cam_emission"], r0["cam_emission"] * 0.5, rel_tol=1e-6)
assert math.isclose(r1["spill_emission"], r0["spill_emission"] * 0.5, rel_tol=1e-6)
assert r1["glare_threshold"] > r1["cam_emission"]
assert r1["x_sign"] == -1.0  # flipped from default right -> left
assert r1["rim"] == 0.5
assert r1["world_rgb"] == (0.05, 0.06, 0.07)

# Explicit kwargs override config dict fields
r2 = mod.resolve_lighting_profile(
    {"profile": "north-window-editorial", "side": "right", "exposure_bias": 0.5, "rim": False},
    side="left",
    exposure_bias=-0.5,
    rim=True,
)
assert r2["side"] == "left"
assert r2["x_sign"] == 1.0
assert math.isclose(r2["exposure_bias"], -0.5, rel_tol=1e-6)
assert r2["rim"] == 1.0

# 2. Blender 5.x & 4.x mock harness for apply_lighting_profile + configure_screen_material
class Socket:
    def __init__(self, name, default_value=None, enabled=True):
        self.name = name
        self.default_value = default_value
        self.enabled = enabled

class SocketList(list):
    def __contains__(self, item):
        if isinstance(item, str):
            return any(s.name == item for s in self)
        return super().__contains__(item)
    def __getitem__(self, key):
        if isinstance(key, str):
            for s in self:
                if s.name == key:
                    return s
            raise KeyError(key)
        return super().__getitem__(key)

class RampElement:
    def __init__(self, position, color):
        self.position = position
        self.color = color

class RampElements(list):
    def new(self, position):
        e = RampElement(position, (0.0, 0.0, 0.0, 1.0))
        self.append(e)
        return e

class Node:
    def __init__(self, kind, blender5=True):
        self.bl_idname = kind
        self.name = kind
        self.inputs = SocketList()
        self.outputs = SocketList()
        self._data_type = "FLOAT"
        if kind == "ShaderNodeOutputLight":
            self.inputs.append(Socket("Surface"))
        elif kind == "ShaderNodeEmission":
            self.inputs.extend([Socket("Color"), Socket("Strength", 1.0)])
            self.outputs.append(Socket("Emission"))
        elif kind == "ShaderNodeBlackbody":
            self.inputs.append(Socket("Temperature", 5600.0))
            self.outputs.append(Socket("Color"))
        elif kind == "ShaderNodeNewGeometry":
            self.outputs.append(Socket("Parametric"))
        elif kind == "ShaderNodeSeparateXYZ":
            self.inputs.append(Socket("Vector"))
            self.outputs.extend([Socket("X"), Socket("Y"), Socket("Z")])
        elif kind == "ShaderNodeValToRGB":
            self.inputs.append(Socket("Fac"))
            self.outputs.append(Socket("Color"))
            self.color_ramp = SimpleNamespace(
                interpolation="LINEAR",
                elements=RampElements([RampElement(0.0, (0, 0, 0, 1)), RampElement(1.0, (1, 1, 1, 1))]),
            )
        elif kind == "ShaderNodeMix":
            # Include disabled FLOAT + enabled RGBA sockets to verify Blender 4.x/5.x safety
            self.inputs.extend([
                Socket("Factor", 0.5, enabled=True),
                Socket("A", 0.0, enabled=True),
                Socket("B", 0.0, enabled=True),
                Socket("A", (0, 0, 0, 1), enabled=False),
                Socket("B", (0, 0, 0, 1), enabled=False),
            ])
            self.outputs.extend([
                Socket("Result", enabled=True),
                Socket("Result", enabled=False),
            ])
        elif kind == "ShaderNodeOutputWorld":
            self.inputs.append(Socket("Surface"))
        elif kind == "ShaderNodeBackground":
            self.inputs.extend([Socket("Color", (0, 0, 0, 1)), Socket("Strength", 1.0)])
            self.outputs.append(Socket("Background"))
        elif kind == "ShaderNodeOutputMaterial":
            self.inputs.append(Socket("Surface"))
        elif kind == "ShaderNodeBsdfDiffuse":
            self.inputs.extend([Socket("Color", (0, 0, 0, 1)), Socket("Roughness", 0.5)])
            self.outputs.append(Socket("BSDF"))
        elif kind == "ShaderNodeBsdfGlossy":
            self.inputs.extend([Socket("Color", (0.8, 0.8, 0.8, 1.0)), Socket("Roughness", 0.5)])
            self.outputs.append(Socket("BSDF"))
        elif kind == "ShaderNodeFresnel":
            self.inputs.append(Socket("IOR", 1.45))
            self.outputs.append(Socket("Fac"))
        elif kind == "ShaderNodeMixShader":
            self.inputs.extend([Socket("Fac", 0.5), Socket("Shader"), Socket("Shader")])
            self.outputs.append(Socket("Shader"))
        elif kind == "ShaderNodeBsdfPrincipled":
            self.inputs.extend([
                Socket("Base Color", (0.8, 0.8, 0.8, 1.0)),
                Socket("Roughness", 0.5),
                Socket("Specular IOR Level", 0.5),
                Socket("Coat Weight", 0.0),
                Socket("Coat IOR", 1.5),
                Socket("Coat Roughness", 0.03),
                Socket("Emission Color", (0, 0, 0, 1)),
                Socket("Emission Strength", 0.0),
            ])
            self.outputs.append(Socket("BSDF"))
        elif kind == "ShaderNodeLightPath":
            self.outputs.append(Socket("Is Camera Ray"))
        elif kind == "ShaderNodeTexImage":
            self.image = None
            self.extension = "REPEAT"
            self.image_user = SimpleNamespace(
                frame_duration=1, frame_start=1, frame_offset=0, use_auto_refresh=False
            )
            self.outputs.append(Socket("Color"))
        elif kind == "CompositorNodeGlare":
            self.inputs.append(Socket("Image"))
            self.outputs.append(Socket("Image"))
            if blender5:
                self.inputs.append(Socket("Threshold", 1.2))
            else:
                self.threshold = 1.2

    @property
    def data_type(self):
        return self._data_type

    @data_type.setter
    def data_type(self, value):
        self._data_type = value
        if self.bl_idname == "ShaderNodeMix":
            is_rgba = value == "RGBA"
            self.inputs[1].enabled = not is_rgba
            self.inputs[2].enabled = not is_rgba
            self.inputs[3].enabled = is_rgba
            self.inputs[4].enabled = is_rgba
            self.outputs[0].enabled = not is_rgba
            self.outputs[1].enabled = is_rgba

class NodeCollection(list):
    def __init__(self, blender5=True):
        super().__init__()
        self._blender5 = blender5
    def new(self, kind):
        n = Node(kind, blender5=self._blender5)
        self.append(n)
        return n
    def get(self, name):
        for n in self:
            if n.name == name:
                return n
        return None

class LinkCollection(list):
    def new(self, src, dst):
        self.append((src, dst))

class NodeTree:
    def __init__(self, blender5=True):
        self.nodes = NodeCollection(blender5=blender5)
        self.links = LinkCollection()

class LightData:
    def __init__(self, name, kind, blender5=True):
        self.name = name
        self.type = kind
        self.shape = "SQUARE"
        self.size = 1.0
        self.size_y = 1.0
        self.energy = 10.0
        self.spread = math.pi
        self.use_nodes_touched = False
        self._use_nodes = blender5
        self.node_tree = NodeTree(blender5=blender5)

    @property
    def use_nodes(self):
        return self._use_nodes

    @use_nodes.setter
    def use_nodes(self, val):
        self.use_nodes_touched = True
        self._use_nodes = val

class MaterialData:
    def __init__(self, name, blender5=True):
        self.name = name
        self.use_nodes_touched = False
        self._use_nodes = blender5
        self.node_tree = NodeTree(blender5=blender5)

    @property
    def use_nodes(self):
        return self._use_nodes

    @use_nodes.setter
    def use_nodes(self, val):
        self.use_nodes_touched = True
        self._use_nodes = val

class WorldData:
    def __init__(self, name, blender5=True):
        self.name = name
        self.use_nodes_touched = False
        self._use_nodes = blender5
        self.node_tree = NodeTree(blender5=blender5)
        bg = self.node_tree.nodes.new("ShaderNodeBackground")
        bg.name = "Background"

    @property
    def use_nodes(self):
        return self._use_nodes

    @use_nodes.setter
    def use_nodes(self, val):
        self.use_nodes_touched = True
        self._use_nodes = val

class MeshData:
    def __init__(self, name):
        self.name = name
        self.materials = []
        self.verts = []
        self.faces = []
    def from_pydata(self, verts, edges, faces):
        self.verts = verts
        self.faces = faces
    def update(self):
        pass

class MockObject:
    def __init__(self, name, data=None):
        self.name = name
        self.data = data
        self.type = "LIGHT" if isinstance(data, LightData) else "MESH"
        self.location = (0.0, 0.0, 0.0)
        self.rotation_euler = (0.0, 0.0, 0.0)
        self.scale = (1.0, 1.0, 1.0)
        self.visible_camera = True
        self.visible_diffuse = True
        self.visible_glossy = True
        self.visible_transmission = True
        self.visible_shadow = True
        self.light_linking = SimpleNamespace(receiver_collection=None)
        self.active_material = None

class MockCollection:
    def __init__(self, name):
        self.name = name
        self.collection_objects = []
        self._objects = []
        self._children = []
        self.objects = SimpleNamespace(link=self._link_obj)
        self.children = SimpleNamespace(link=lambda c: self._children.append(c))

    def _link_obj(self, obj):
        self._objects.append(obj)
        self.collection_objects.append(SimpleNamespace(object=obj, light_linking=SimpleNamespace(link_state="INCLUDE")))

def make_mock_bpy(version=(5, 2, 2)):
    blender5 = version >= (5, 0, 0)
    materials = {}
    def new_mat(name):
        m = MaterialData(name, blender5=blender5)
        materials[name] = m
        return m
    def load_img(path, check_existing=True):
        return SimpleNamespace(filepath=path, source="FILE", colorspace_settings=SimpleNamespace(name="Linear"))
    return SimpleNamespace(
        app=SimpleNamespace(version=version),
        data=SimpleNamespace(
            lights=SimpleNamespace(new=lambda name, type="AREA": LightData(name, type, blender5=blender5)),
            materials=SimpleNamespace(new=new_mat, get=lambda name: materials.get(name)),
            worlds=SimpleNamespace(new=lambda name: WorldData(name, blender5=blender5)),
            meshes=SimpleNamespace(new=lambda name: MeshData(name)),
            objects=SimpleNamespace(new=lambda name, data=None: MockObject(name, data)),
            collections=SimpleNamespace(new=lambda name: MockCollection(name)),
            images=SimpleNamespace(load=load_img),
        ),
    )

def make_scene(version=(5, 2, 2)):
    blender5 = version >= (5, 0, 0)
    comp_tree = NodeTree(blender5=blender5)
    glare = comp_tree.nodes.new("CompositorNodeGlare")
    sc = SimpleNamespace(
        collection=MockCollection("Scene Collection"),
        view_settings=SimpleNamespace(exposure=0.0),
        world=None,
        camera=SimpleNamespace(location=(1.4, -3.5, 0.6)),
        objects=[],
    )
    if blender5:
        sc.compositing_node_group = comp_tree
    else:
        sc.node_tree = comp_tree
    return sc, glare

# Run every profile on Blender 5.2 mock and verify invariants
for slug, pol in (
    ("layered-gradient-scrim", "dark"),
    ("layered-gradient-scrim", "light"),
    ("darkfield-rim-hero", "dark"),
    ("swiss-industrial-tabletop", "light"),
    ("architectural-chiaroscuro", "dark"),
    ("architectural-chiaroscuro", "light"),
    ("north-window-editorial", "dark"),
    ("north-window-editorial", "light"),
):
    mbpy = make_mock_bpy((5, 2, 2))
    sc, glare = make_scene((5, 2, 2))
    screen_obj = MockObject("Screen", MeshData("ScreenMesh"))
    bezel_obj = MockObject("Bezel", MeshData("BezelMesh"))
    slab_obj = MockObject("Slab", MeshData("SlabMesh"))

    rig = mod.apply_lighting_profile(
        sc,
        slug,
        anchor=(0.0, 0.0, 0.0),
        device_scale=1.0,
        camera=sc.camera,
        screen_objects=[screen_obj, bezel_obj],
        set_objects=[slab_obj],
        polarity=pol,
        _bpy=mbpy,
    )
    assert rig["slug"] == slug
    assert rig["polarity"] == pol
    assert math.isclose(sc.view_settings.exposure, rig["exposure"], rel_tol=1e-6)
    assert len(rig["lights"]) >= 2
    assert len(rig["flags"]) >= 1

    # Blender 5.2: use_nodes must NOT be touched (< (5,1,0) guard)
    for lobj in rig["lights"]:
        assert lobj.data.use_nodes_touched is False
        assert not hasattr(lobj.data, "light_linking")
        assert lobj.visible_camera is False

    # Every negative fill flag is invisible to camera and visible to glossy
    for fobj in rig["flags"]:
        assert fobj.visible_camera is False
        assert fobj.visible_glossy is True

    # Glare threshold raised above cam_emission
    assert glare.inputs["Threshold"].default_value >= rig["glare_threshold"]
    assert glare.inputs["Threshold"].default_value > rig["cam_emission"]

    if slug == "layered-gradient-scrim":
        sweep = [l for l in rig["lights"] if l.name == "GlassSweepDiag"][0]
        assert sweep.visible_diffuse is False
        assert sweep.visible_glossy is True
        rc = sweep.light_linking.receiver_collection
        assert rc is not None
        assert [co.object for co in rc.collection_objects] == [screen_obj, bezel_obj]
        assert all(co.light_linking.link_state == "INCLUDE" for co in rc.collection_objects)

        overhead = [l for l in rig["lights"] if l.name == "ScrimOverhead"][0]
        rc_ov = overhead.light_linking.receiver_collection
        assert rc_ov is not None
        assert all(co.light_linking.link_state == "EXCLUDE" for co in rc_ov.collection_objects)

    if slug == "swiss-industrial-tabletop":
        assert len(rig["reflectors"]) == 2
        assert len(rig["flags"]) == 4
        ov = [l for l in rig["lights"] if l.name == "SwissOverheadSoftbox"][0]
        assert all(co.light_linking.link_state == "EXCLUDE" for co in ov.light_linking.receiver_collection.collection_objects)

    if slug == "architectural-chiaroscuro":
        assert len(rig["gobos"]) == 2
        for jaw in rig["gobos"]:
            assert jaw.visible_shadow is True
            assert jaw.visible_camera is False

# Verify device_scale inverse-square energy scaling, anchor offset, side mirroring, and rim=False
mbpy_s = make_mock_bpy((5, 2, 2))
sc_s, _ = make_scene((5, 2, 2))
scr_s = MockObject("Screen", MeshData("ScreenMesh"))
rig_scaled = mod.apply_lighting_profile(
    sc_s,
    {"profile": "layered-gradient-scrim", "side": "left", "rim": False},
    anchor=(1.0, 2.0, 3.0),
    device_scale=0.5,
    screen_objects=[scr_s],
    polarity="dark",
    _bpy=mbpy_s,
)
light_names = [l.name for l in rig_scaled["lights"]]
assert "ScrimOverhead" in light_names
assert "StripRight" not in light_names
assert "GlassSweepDiag" not in light_names
ov_scaled = [l for l in rig_scaled["lights"] if l.name == "ScrimOverhead"][0]
assert math.isclose(ov_scaled.data.energy, 16.0 * 0.25, rel_tol=1e-6)
assert math.isclose(ov_scaled.location[0], 1.0, rel_tol=1e-6)
assert math.isclose(ov_scaled.location[1], 2.0 + 0.16 * 0.5, rel_tol=1e-6)
assert math.isclose(ov_scaled.location[2], 3.0 + 1.32 * 0.5, rel_tol=1e-6)
wall_scaled = [l for l in rig_scaled["lights"] if l.name == "WallSoftGraze"][0]
assert math.isclose(wall_scaled.location[0], 1.0 + (-0.45) * (-1.0) * 0.5, rel_tol=1e-6)

# Verify Blender 4.2 path: use_nodes IS set to True, 4.x Glare attribute threshold updated
mbpy4 = make_mock_bpy((4, 2, 0))
sc4, glare4 = make_scene((4, 2, 0))
scr4 = MockObject("Screen", MeshData("ScreenMesh"))
rig4 = mod.apply_lighting_profile(
    sc4,
    "darkfield-rim-hero",
    screen_objects=[scr4],
    polarity="dark",
    _bpy=mbpy4,
)
assert all(l.data.use_nodes_touched is True for l in rig4["lights"])
assert glare4.threshold >= rig4["glare_threshold"]

# Verify configure_screen_material preserves existing image sequence & configures AR glass + Light Path split
existing_mat = mbpy4.data.materials.new("ExistingScreen")
seq_img = SimpleNamespace(name="ui_seq", source="SEQUENCE")
tex_old = existing_mat.node_tree.nodes.new("ShaderNodeTexImage")
tex_old.image = seq_img
tex_old.image_user.frame_duration = 120
tex_old.image_user.use_auto_refresh = True
scr4.active_material = existing_mat

mat_info = mod.configure_screen_material(scr4, rig4, _bpy=mbpy4)
assert mat_info["material"] is existing_mat
assert math.isclose(mat_info["cam_emission"], rig4["cam_emission"], rel_tol=1e-6)
assert math.isclose(mat_info["spill_emission"], rig4["spill_emission"], rel_tol=1e-6)
assert mat_info["coat_ior"] == 1.35
assert mat_info["coat_roughness"] == 0.012

nt = existing_mat.node_tree
emission_node = [n for n in nt.nodes if n.bl_idname == "ShaderNodeEmission"][0]
glossy_node = [n for n in nt.nodes if n.bl_idname == "ShaderNodeBsdfGlossy"][0]
fresnel_node = [n for n in nt.nodes if n.bl_idname == "ShaderNodeFresnel"][0]
mix_shader_node = [n for n in nt.nodes if n.bl_idname == "ShaderNodeMixShader"][0]
assert fresnel_node.inputs["IOR"].default_value == 1.35
assert glossy_node.inputs["Roughness"].default_value == 0.012
assert glossy_node.inputs["Color"].default_value == (1.0, 1.0, 1.0, 1.0)
assert emission_node is not None and mix_shader_node is not None
assert not [n for n in nt.nodes if n.bl_idname == "ShaderNodeBsdfPrincipled"]
mix = [n for n in nt.nodes if n.bl_idname == "ShaderNodeMix"][0]
assert mix.data_type == "FLOAT"
assert math.isclose(mix.inputs["A"].default_value, rig4["spill_emission"], rel_tol=1e-6)
assert math.isclose(mix.inputs["B"].default_value, rig4["cam_emission"], rel_tol=1e-6)
tex_new = [n for n in nt.nodes if n.bl_idname == "ShaderNodeTexImage"][0]
assert tex_new.image is seq_img
assert tex_new.image_user.frame_duration == 120
assert tex_new.image_user.use_auto_refresh is True

print("ALL_PYTHON_LIGHTING_TESTS_OK")
`;
    const run = spawnSync(python3!, ["-c", script], { encoding: "utf8" });
    assert.equal(
      run.status,
      0,
      `python3 failed:\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`,
    );
    assert.match(run.stdout, /ALL_PYTHON_LIGHTING_TESTS_OK/);
  },
);

test(
  "reel.lighting.py links all screens in GlassSweepDiag, clamps backdrop lights before close walls, and coordinates Glare threshold with reel.camera.py in both orders",
  { skip: !python3 && "python3 is not installed" },
  () => {
    const script = `
import importlib.util
import math
from types import SimpleNamespace

spec_l = importlib.util.spec_from_file_location("reel_lighting", ${JSON.stringify(lightingPyPath)})
lighting = importlib.util.module_from_spec(spec_l)
spec_l.loader.exec_module(lighting)

spec_c = importlib.util.spec_from_file_location("reel_camera", ${JSON.stringify(cameraPyPath)})
camera = importlib.util.module_from_spec(spec_c)
spec_c.loader.exec_module(camera)

class Socket:
    def __init__(self, name, default_value=None, enabled=True):
        self.name = name
        self.default_value = default_value
        self.enabled = enabled

class SocketList(list):
    def __contains__(self, item):
        if isinstance(item, str):
            return any(s.name == item for s in self)
        return super().__contains__(item)
    def __getitem__(self, key):
        if isinstance(key, str):
            for s in self:
                if s.name == key:
                    return s
            raise KeyError(key)
        return super().__getitem__(key)

class RampElement:
    def __init__(self, position, color):
        self.position = position
        self.color = color

class RampElements(list):
    def new(self, position):
        e = RampElement(position, (0.0, 0.0, 0.0, 1.0))
        self.append(e)
        return e

class Node:
    def __init__(self, kind, blender5=True):
        self.bl_idname = kind
        self.name = kind
        self.inputs = SocketList()
        self.outputs = SocketList()
        self._data_type = "FLOAT"
        if kind == "ShaderNodeOutputLight":
            self.inputs.append(Socket("Surface"))
        elif kind == "ShaderNodeEmission":
            self.inputs.extend([Socket("Color"), Socket("Strength", 1.0)])
            self.outputs.append(Socket("Emission"))
        elif kind == "ShaderNodeBlackbody":
            self.inputs.append(Socket("Temperature", 5600.0))
            self.outputs.append(Socket("Color"))
        elif kind == "ShaderNodeNewGeometry":
            self.outputs.append(Socket("Parametric"))
        elif kind == "ShaderNodeSeparateXYZ":
            self.inputs.append(Socket("Vector"))
            self.outputs.extend([Socket("X"), Socket("Y"), Socket("Z")])
        elif kind == "ShaderNodeValToRGB":
            self.inputs.append(Socket("Fac"))
            self.outputs.append(Socket("Color"))
            self.color_ramp = SimpleNamespace(
                interpolation="LINEAR",
                elements=RampElements([RampElement(0.0, (0, 0, 0, 1)), RampElement(1.0, (1, 1, 1, 1))]),
            )
        elif kind == "ShaderNodeMix":
            self.inputs.extend([
                Socket("Factor", 0.5, enabled=True),
                Socket("A", 0.0, enabled=True),
                Socket("B", 0.0, enabled=True),
                Socket("A", (0, 0, 0, 1), enabled=False),
                Socket("B", (0, 0, 0, 1), enabled=False),
            ])
            self.outputs.extend([Socket("Result", enabled=True), Socket("Result", enabled=False)])
        elif kind == "ShaderNodeOutputWorld":
            self.inputs.append(Socket("Surface"))
        elif kind == "ShaderNodeBackground":
            self.inputs.extend([Socket("Color", (0, 0, 0, 1)), Socket("Strength", 1.0)])
            self.outputs.append(Socket("Background"))
        elif kind == "ShaderNodeOutputMaterial":
            self.inputs.append(Socket("Surface"))
        elif kind == "ShaderNodeBsdfDiffuse":
            self.inputs.extend([Socket("Color", (0, 0, 0, 1)), Socket("Roughness", 0.5)])
            self.outputs.append(Socket("BSDF"))
        elif kind == "CompositorNodeRLayers":
            self.outputs.append(Socket("Image"))
        elif kind == "CompositorNodeGlare":
            self.inputs.append(Socket("Image"))
            self.outputs.append(Socket("Image"))
            if blender5:
                for name in ("Type", "Quality", "Threshold", "Smoothness", "Strength", "Size"):
                    self.inputs.append(Socket(name, 1.0))
            else:
                self.glare_type = None
                self.quality = None
                self.threshold = 1.0
                self.mix = -0.9
                self.size = 7
        elif kind == "CompositorNodeLensdist":
            self.inputs.extend([Socket("Image"), Socket("Distortion", 0.0), Socket("Dispersion", 0.0)])
            self.outputs.append(Socket("Image"))
            if blender5:
                self.inputs.append(Socket("Fit", False))
            else:
                self.use_fit = False
        elif kind in ("NodeGroupOutput", "CompositorNodeComposite"):
            self.inputs.append(Socket("Image"))

    @property
    def data_type(self):
        return self._data_type

    @data_type.setter
    def data_type(self, value):
        self._data_type = value
        if self.bl_idname == "ShaderNodeMix":
            is_rgba = value == "RGBA"
            self.inputs[1].enabled = not is_rgba
            self.inputs[2].enabled = not is_rgba
            self.inputs[3].enabled = is_rgba
            self.inputs[4].enabled = is_rgba
            self.outputs[0].enabled = not is_rgba
            self.outputs[1].enabled = is_rgba

class NodeCollection(list):
    def __init__(self, blender5=True):
        super().__init__()
        self._blender5 = blender5
    def new(self, kind):
        n = Node(kind, blender5=self._blender5)
        self.append(n)
        return n
    def get(self, name):
        for n in self:
            if n.name == name:
                return n
        return None

class LinkCollection(list):
    def new(self, src, dst):
        self.append((src, dst))

class Interface:
    def __init__(self):
        self.items_tree = []
    def new_socket(self, name, in_out, socket_type):
        self.items_tree.append(SimpleNamespace(name=name, in_out=in_out, socket_type=socket_type))

class NodeTree:
    def __init__(self, blender5=True):
        self.nodes = NodeCollection(blender5=blender5)
        self.links = LinkCollection()
        if blender5:
            self.interface = Interface()

class LightData:
    def __init__(self, name, kind, blender5=True):
        self.name = name
        self.type = kind
        self.shape = "SQUARE"
        self.size = 1.0
        self.size_y = 1.0
        self.energy = 10.0
        self.spread = math.pi
        self.use_nodes = blender5
        self.node_tree = NodeTree(blender5=blender5)

class MaterialData:
    def __init__(self, name, blender5=True):
        self.name = name
        self.use_nodes = blender5
        self.node_tree = NodeTree(blender5=blender5)

class WorldData:
    def __init__(self, name, blender5=True):
        self.name = name
        self.use_nodes = blender5
        self.node_tree = NodeTree(blender5=blender5)
        bg = self.node_tree.nodes.new("ShaderNodeBackground")
        bg.name = "Background"

class MeshData:
    def __init__(self, name, vertices=()):
        self.name = name
        self.materials = []
        self.vertices = [SimpleNamespace(co=v) for v in vertices]
    def from_pydata(self, verts, edges, faces):
        self.vertices = [SimpleNamespace(co=v) for v in verts]
    def update(self):
        pass

class MockObject:
    def __init__(self, name, data=None, location=(0.0, 0.0, 0.0), scale=(1.0, 1.0, 1.0)):
        self.name = name
        self.data = data
        self.type = "LIGHT" if isinstance(data, LightData) else "MESH"
        self.location = location
        self.rotation_euler = (0.0, 0.0, 0.0)
        self.scale = scale
        self.visible_camera = True
        self.visible_diffuse = True
        self.visible_glossy = True
        self.visible_transmission = True
        self.visible_shadow = True
        self.light_linking = SimpleNamespace(receiver_collection=None)
        self.active_material = None

class MockCollection:
    def __init__(self, name):
        self.name = name
        self.collection_objects = []
        self._objects = []
        self._children = []
        self.objects = SimpleNamespace(link=self._link_obj)
        self.children = SimpleNamespace(link=lambda c: self._children.append(c))
    def _link_obj(self, obj):
        self._objects.append(obj)
        self.collection_objects.append(SimpleNamespace(object=obj, light_linking=SimpleNamespace(link_state="INCLUDE")))

class DictScene(dict):
    def __init__(self, version=(5, 2, 2)):
        super().__init__()
        blender5 = version >= (5, 0, 0)
        self.collection = MockCollection("Scene Collection")
        self.view_settings = SimpleNamespace(exposure=0.0)
        self.render = SimpleNamespace(use_compositing=False, compositor_device="CPU")
        self.world = None
        self.camera = SimpleNamespace(
            location=(1.4, -3.5, 0.6),
            rotation_euler=(0.0, 0.0, 0.0),
            data=SimpleNamespace(
                sensor_width=36.0,
                lens=50.0,
                dof=SimpleNamespace(use_dof=False, aperture_fstop=2.8, aperture_blades=0, focus_object=None),
            ),
        )
        self.objects = []
        if blender5:
            self.compositing_node_group = NodeTree(blender5=True)
        else:
            self.use_nodes = False
            self.node_tree = NodeTree(blender5=False)

def make_mock_bpy(version=(5, 2, 2)):
    blender5 = version >= (5, 0, 0)
    materials = {}
    def new_mat(name):
        m = MaterialData(name, blender5=blender5)
        materials[name] = m
        return m
    return SimpleNamespace(
        app=SimpleNamespace(version=version),
        data=SimpleNamespace(
            lights=SimpleNamespace(new=lambda name, type="AREA": LightData(name, type, blender5=blender5)),
            materials=SimpleNamespace(new=new_mat, get=lambda name: materials.get(name)),
            worlds=SimpleNamespace(new=lambda name: WorldData(name, blender5=blender5)),
            meshes=SimpleNamespace(new=lambda name: MeshData(name)),
            objects=SimpleNamespace(new=lambda name, data=None: MockObject(name, data)),
            collections=SimpleNamespace(new=lambda name: MockCollection(name)),
        ),
    )

# --- 1. Multi-screen GlassSweepDiag (dual-device: laptop + phone) ---
mbpy1 = make_mock_bpy((5, 2, 2))
sc1 = DictScene((5, 2, 2))
laptop_screen = MockObject("LaptopScreen", MeshData("LaptopScreenMesh"))
phone_screen = MockObject("PhoneScreen", MeshData("PhoneScreenMesh"))
rig_dual = lighting.apply_lighting_profile(
    sc1,
    "layered-gradient-scrim",
    screen_objects=[laptop_screen, phone_screen],
    polarity="dark",
    _bpy=mbpy1,
)
sweep = [l for l in rig_dual["lights"] if l.name == "GlassSweepDiag"][0]
rc = sweep.light_linking.receiver_collection
assert [co.object for co in rc.collection_objects] == [laptop_screen, phone_screen]
assert all(co.light_linking.link_state == "INCLUDE" for co in rc.collection_objects)

# --- 2. Close backdrop wall clamping via set_objects + cyclorama + explicit backdrop_y ---
floor_slab = MockObject(
    "FloorSlab",
    MeshData("FloorMesh", [(-3.0, -3.0, 0.0), (3.0, -3.0, 0.0), (3.0, 3.0, 0.0), (-3.0, 3.0, 0.0)]),
)
close_wall = MockObject(
    "CloseBackWall",
    MeshData("WallMesh", [(-3.0, 0.50, 0.0), (3.0, 0.50, 0.0), (3.0, 0.50, 2.5), (-3.0, 0.50, 2.5)]),
)
far_wall = MockObject(
    "FarBackWall",
    MeshData("FarWallMesh", [(-3.0, 1.50, 0.0), (3.0, 1.50, 0.0), (3.0, 1.50, 2.5), (-3.0, 1.50, 2.5)]),
)

# 2a. WallSoftGraze clamped before close wall (y=0.50), untouched before far wall (y=1.50)
rig_wall_close = lighting.apply_lighting_profile(
    DictScene((5, 2, 2)),
    "layered-gradient-scrim",
    screen_objects=[laptop_screen],
    set_objects=[floor_slab, close_wall],
    polarity="dark",
    _bpy=make_mock_bpy((5, 2, 2)),
)
assert math.isclose(rig_wall_close["backdrop_y"], 0.50, rel_tol=1e-6)
graze_close = [l for l in rig_wall_close["lights"] if l.name == "WallSoftGraze"][0]
assert graze_close.location[1] < 0.50 - 0.10

rig_wall_far = lighting.apply_lighting_profile(
    DictScene((5, 2, 2)),
    "layered-gradient-scrim",
    screen_objects=[laptop_screen],
    set_objects=[floor_slab, far_wall],
    polarity="dark",
    _bpy=make_mock_bpy((5, 2, 2)),
)
assert math.isclose(rig_wall_far["backdrop_y"], 1.50, rel_tol=1e-6)
graze_far = [l for l in rig_wall_far["lights"] if l.name == "WallSoftGraze"][0]
assert math.isclose(graze_far.location[1], 0.72, rel_tol=1e-6)

# 2b. DarkfieldSilhouetteHalo clamped before close wall (y=0.45)
very_close_wall = MockObject(
    "VeryCloseWall",
    MeshData("VCWallMesh", [(-2.0, 0.45, 0.0), (2.0, 0.45, 0.0), (2.0, 0.45, 2.0), (-2.0, 0.45, 2.0)]),
)
rig_halo_close = lighting.apply_lighting_profile(
    DictScene((5, 2, 2)),
    "darkfield-rim-hero",
    screen_objects=[laptop_screen],
    set_objects=[floor_slab, very_close_wall],
    polarity="dark",
    _bpy=make_mock_bpy((5, 2, 2)),
)
halo_close = [l for l in rig_halo_close["lights"] if l.name == "DarkfieldSilhouetteHalo"][0]
assert halo_close.location[1] < 0.45 - 0.08

# 2c. Seamless cyclorama (floor + vertical wall in one mesh): floor ignored, wall y=0.55 detected
cyclorama = MockObject(
    "Cyclorama",
    MeshData(
        "CycMesh",
        [
            (-3.0, -2.0, 0.0), (3.0, -2.0, 0.0),
            (-3.0, 0.55, 0.0), (3.0, 0.55, 0.0),
            (-3.0, 0.55, 2.4), (3.0, 0.55, 2.4),
        ],
    ),
)
rig_cyc = lighting.apply_lighting_profile(
    DictScene((5, 2, 2)),
    "layered-gradient-scrim",
    screen_objects=[laptop_screen],
    set_objects=[cyclorama],
    polarity="dark",
    _bpy=make_mock_bpy((5, 2, 2)),
)
assert math.isclose(rig_cyc["backdrop_y"], 0.55, rel_tol=1e-6)
graze_cyc = [l for l in rig_cyc["lights"] if l.name == "WallSoftGraze"][0]
assert graze_cyc.location[1] < 0.55 - 0.10

# 2d. Explicit backdrop_y override with non-zero anchor & device_scale
rig_explicit = lighting.apply_lighting_profile(
    DictScene((5, 2, 2)),
    "layered-gradient-scrim",
    anchor=(1.0, 2.0, 0.5),
    device_scale=0.5,
    screen_objects=[laptop_screen],
    backdrop_y=2.25,
    polarity="dark",
    _bpy=make_mock_bpy((5, 2, 2)),
)
assert math.isclose(rig_explicit["backdrop_y"], 2.25, rel_tol=1e-6)
graze_exp = [l for l in rig_explicit["lights"] if l.name == "WallSoftGraze"][0]
assert graze_exp.location[1] < 2.25 - 0.05

# --- 3. Order independence reel.lighting <-> reel.camera for Glare Threshold ---
for version in ((5, 2, 2), (4, 2, 0)):
    is_b5 = version >= (5, 0, 0)

    # 3a. Order A: lighting -> camera (cooke-s4-vision3 profile threshold 1.65 < 1.15 * cam_emission)
    sc_a = DictScene(version)
    rig_a = lighting.apply_lighting_profile(
        sc_a,
        "layered-gradient-scrim",
        screen_objects=[laptop_screen],
        polarity="light",
        _bpy=make_mock_bpy(version),
    )
    assert math.isclose(sc_a["device_reel_screen_cam_emission"], rig_a["cam_emission"], rel_tol=1e-6)
    camera.apply_camera_profile(sc_a, sc_a.camera, "cooke-s4-vision3")
    tree_a = sc_a.compositing_node_group if is_b5 else sc_a.node_tree
    glare_a = [n for n in tree_a.nodes if n.bl_idname == "CompositorNodeGlare"][0]
    thresh_a = glare_a.inputs["Threshold"].default_value if is_b5 else glare_a.threshold
    assert thresh_a >= 1.15 * rig_a["cam_emission"] - 1e-6

    # 3b. Order B: camera -> lighting
    sc_b = DictScene(version)
    camera.apply_camera_profile(sc_b, sc_b.camera, "cooke-s4-vision3")
    tree_b = sc_b.compositing_node_group if is_b5 else sc_b.node_tree
    glare_b = [n for n in tree_b.nodes if n.bl_idname == "CompositorNodeGlare"][0]
    before_b = glare_b.inputs["Threshold"].default_value if is_b5 else glare_b.threshold
    assert math.isclose(before_b, 1.65, rel_tol=1e-6)

    rig_b = lighting.apply_lighting_profile(
        sc_b,
        "layered-gradient-scrim",
        screen_objects=[laptop_screen],
        polarity="light",
        _bpy=make_mock_bpy(version),
    )
    assert math.isclose(sc_b["device_reel_screen_cam_emission"], rig_b["cam_emission"], rel_tol=1e-6)
    after_b = glare_b.inputs["Threshold"].default_value if is_b5 else glare_b.threshold
    assert after_b >= 1.15 * rig_b["cam_emission"] - 1e-6
    assert after_b >= rig_b["glare_threshold"] - 1e-6

print("ALL_POLISH_TESTS_OK")
`;
    const run = spawnSync(python3!, ["-c", script], { encoding: "utf8" });
    assert.equal(
      run.status,
      0,
      `python3 failed:\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`,
    );
    assert.match(run.stdout, /ALL_POLISH_TESTS_OK/);
  },
);
