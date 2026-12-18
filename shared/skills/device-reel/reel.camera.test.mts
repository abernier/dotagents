import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cameraProfileSlugs, resolveCameraProfile } from "./reel.cameras.mts";
import { UsageError } from "./reel.cli.mts";

const skill = dirname(fileURLToPath(import.meta.url));
const camerasPath = join(skill, "cameras.json");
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

test("cameras.json defines schemaVersion 1 with the 4 iconic optical profiles", () => {
  const catalog = JSON.parse(readFileSync(camerasPath, "utf8"));
  assert.equal(catalog.schemaVersion, 1);
  assert.deepEqual(Object.keys(catalog.profiles), [
    "alexa35-master-macro",
    "hasselblad-xcd-120-macro",
    "leica-apo-75",
    "cooke-s4-vision3",
  ]);
  assert.deepEqual(cameraProfileSlugs(), [
    "alexa35-master-macro",
    "hasselblad-xcd-120-macro",
    "leica-apo-75",
    "cooke-s4-vision3",
  ]);

  assert.equal(catalog.profiles["alexa35-master-macro"].sensorWidthMm, 27.99);
  assert.equal(catalog.profiles["alexa35-master-macro"].lensMm, 100);
  assert.equal(catalog.profiles["alexa35-master-macro"].fstop, 5.6);
  assert.equal(catalog.profiles["alexa35-master-macro"].blades, 9);
  assert.equal(catalog.profiles["alexa35-master-macro"].dispersion, 0.0);
  assert.deepEqual(catalog.profiles["alexa35-master-macro"].grain, {
    kind: "luma",
    strength: 2,
  });

  assert.equal(
    catalog.profiles["hasselblad-xcd-120-macro"].sensorWidthMm,
    43.8,
  );
  assert.equal(catalog.profiles["hasselblad-xcd-120-macro"].lensMm, 120);
  assert.equal(catalog.profiles["hasselblad-xcd-120-macro"].fstop, 4.5);
  assert.equal(catalog.profiles["hasselblad-xcd-120-macro"].vignetteAngle, 0.2);

  assert.equal(catalog.profiles["leica-apo-75"].sensorWidthMm, 36.0);
  assert.equal(catalog.profiles["leica-apo-75"].blades, 11);
  assert.equal(catalog.profiles["leica-apo-75"].dispersion, 0.002);

  assert.equal(catalog.profiles["cooke-s4-vision3"].sensorWidthMm, 36.7);
  assert.equal(catalog.profiles["cooke-s4-vision3"].fstop, 3.5);
  assert.equal(catalog.profiles["cooke-s4-vision3"].blades, 8);
  assert.equal(catalog.profiles["cooke-s4-vision3"].dispersion, 0.004);
  assert.deepEqual(catalog.profiles["cooke-s4-vision3"].grain, {
    kind: "clumped",
    noiseStrength: 8,
    opacity: 0.22,
  });
});

test("resolveCameraProfile handles valid slugs, none/empty, and rejects unknown slugs", () => {
  assert.equal(resolveCameraProfile(undefined), null);
  assert.equal(resolveCameraProfile(null), null);
  assert.equal(resolveCameraProfile(""), null);
  assert.equal(resolveCameraProfile("none"), null);
  assert.equal(resolveCameraProfile("  NONE "), null);

  const profile = resolveCameraProfile("cooke-s4-vision3");
  assert.ok(profile);
  assert.equal(profile.slug, "cooke-s4-vision3");
  assert.equal(profile.vignetteAngle, 0.28);

  assert.throws(
    () => resolveCameraProfile("nonexistent-lens"),
    (error: unknown) =>
      error instanceof UsageError &&
      /unknown camera profile/.test(error.message) &&
      /alexa35-master-macro/.test(error.message),
  );
});

test(
  "reel.camera.py works outside Blender and supports both Blender 5.x and 4.x compositors",
  { skip: !python3 && "python3 is not installed" },
  () => {
    const script = `
import importlib.util
from types import SimpleNamespace

spec = importlib.util.spec_from_file_location("reel_camera", ${JSON.stringify(cameraPyPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

assert mod.list_camera_profiles() == [
    "alexa35-master-macro",
    "hasselblad-xcd-120-macro",
    "leica-apo-75",
    "cooke-s4-vision3",
]
assert mod.load_camera_profile(None) is None
assert mod.load_camera_profile("") is None
assert mod.load_camera_profile("none") is None

try:
    mod.load_camera_profile("unknown")
    raise AssertionError("expected ValueError")
except ValueError as err:
    assert "alexa35-master-macro" in str(err)

class Socket:
    def __init__(self, name, default_value=None):
        self.name = name
        self.default_value = default_value

class SocketMap(dict):
    def __getitem__(self, key):
        if isinstance(key, int):
            return list(self.values())[key]
        return super().__getitem__(key)

class Node:
    def __init__(self, kind, blender5=True):
        self.bl_idname = kind
        self.inputs = SocketMap()
        self.outputs = SocketMap()
        if kind == "CompositorNodeRLayers":
            self.outputs["Image"] = Socket("Image")
        elif kind == "CompositorNodeGlare":
            self.inputs["Image"] = Socket("Image")
            self.outputs["Image"] = Socket("Image")
            if blender5:
                for name in ("Type", "Quality", "Threshold", "Smoothness", "Strength", "Size"):
                    self.inputs[name] = Socket(name)
            else:
                self.glare_type = None
                self.quality = None
                self.threshold = None
                self.mix = None
                self.size = None
        elif kind == "CompositorNodeLensdist":
            self.inputs["Image"] = Socket("Image")
            self.inputs["Distortion"] = Socket("Distortion", 0.0)
            self.inputs["Dispersion"] = Socket("Dispersion", 0.0)
            self.outputs["Image"] = Socket("Image")
            if blender5:
                self.inputs["Fit"] = Socket("Fit", False)
            else:
                self.use_fit = False
        elif kind in ("NodeGroupOutput", "CompositorNodeComposite"):
            self.inputs["Image"] = Socket("Image")

class NodeCollection(list):
    def __init__(self, blender5=True):
        super().__init__()
        self._blender5 = blender5
    def new(self, kind):
        node = Node(kind, blender5=self._blender5)
        self.append(node)
        return node

class LinkCollection(list):
    def new(self, src, dst):
        self.append((src, dst))

class Interface:
    def __init__(self):
        self.items_tree = []
    def new_socket(self, name, in_out, socket_type):
        self.items_tree.append(SimpleNamespace(name=name, in_out=in_out, socket_type=socket_type))

class Tree:
    def __init__(self, blender5=True):
        self.nodes = NodeCollection(blender5=blender5)
        self.links = LinkCollection()
        if blender5:
            self.interface = Interface()

def make_cam():
    return SimpleNamespace(
        location=(1.0, -2.0, 3.0),
        rotation_euler=(0.1, 0.2, 0.3),
        data=SimpleNamespace(
            sensor_width=36.0,
            lens=50.0,
            dof=SimpleNamespace(use_dof=False, aperture_fstop=2.8, aperture_blades=0, focus_object=None),
        ),
    )

# 1. "none" leaves camera and scene untouched
cam0 = make_cam()
sc0 = SimpleNamespace(render=SimpleNamespace(use_compositing=False, compositor_device="CPU"), compositing_node_group=Tree(True))
assert mod.apply_camera_profile(sc0, cam0, "none") is None
assert cam0.data.lens == 50.0
assert cam0.data.dof.use_dof is False
assert sc0.render.use_compositing is False

# 2. Blender 5.x path, zero dispersion (alexa35-master-macro) -> no Lensdist node
cam1 = make_cam()
tree1 = Tree(blender5=True)
sc1 = SimpleNamespace(render=SimpleNamespace(use_compositing=False, compositor_device="CPU"), compositing_node_group=tree1)
focus = object()
applied1 = mod.apply_camera_profile(sc1, cam1, "alexa35-master-macro", focus_obj=focus)
assert applied1["slug"] == "alexa35-master-macro"
assert cam1.location == (1.0, -2.0, 3.0)
assert cam1.rotation_euler == (0.1, 0.2, 0.3)
assert cam1.data.sensor_width == 27.99
assert cam1.data.lens == 100.0
assert cam1.data.dof.use_dof is True
assert cam1.data.dof.aperture_fstop == 5.6
assert cam1.data.dof.aperture_blades == 9
assert cam1.data.dof.focus_object is focus
assert sc1.render.use_compositing is True
assert sc1.render.compositor_device == "GPU"
assert [n.bl_idname for n in tree1.nodes] == [
    "CompositorNodeRLayers",
    "CompositorNodeGlare",
    "NodeGroupOutput",
]
glare1 = tree1.nodes[1]
assert glare1.inputs["Type"].default_value == "Fog Glow"
assert glare1.inputs["Threshold"].default_value == 1.8
assert glare1.inputs["Strength"].default_value == 0.11
assert glare1.inputs["Smoothness"].default_value == 0.25
assert glare1.inputs["Size"].default_value == 0.45
assert len(tree1.links) == 2
assert any(item.name == "Image" and item.in_out == "OUTPUT" for item in tree1.interface.items_tree)

# 3. Blender 5.x path, non-zero dispersion (cooke-s4-vision3) + fstop_override
cam2 = make_cam()
tree2 = Tree(blender5=True)
sc2 = SimpleNamespace(render=SimpleNamespace(use_compositing=False, compositor_device="CPU"), compositing_node_group=tree2)
mod.apply_camera_profile(sc2, cam2, "cooke-s4-vision3", fstop_override=4.2)
assert cam2.data.dof.aperture_fstop == 4.2
assert [n.bl_idname for n in tree2.nodes] == [
    "CompositorNodeRLayers",
    "CompositorNodeGlare",
    "CompositorNodeLensdist",
    "NodeGroupOutput",
]
ld2 = tree2.nodes[2]
assert ld2.inputs["Distortion"].default_value == 0.0
assert ld2.inputs["Dispersion"].default_value == 0.004
assert ld2.inputs["Fit"].default_value is True
assert len(tree2.links) == 3

# 4. Blender 4.x fallback (no compositing_node_group)
cam3 = make_cam()
tree3 = Tree(blender5=False)
sc3 = SimpleNamespace(render=SimpleNamespace(use_compositing=False), use_nodes=False, node_tree=tree3)
mod.apply_camera_profile(sc3, cam3, "leica-apo-75")
assert sc3.use_nodes is True
assert [n.bl_idname for n in tree3.nodes] == [
    "CompositorNodeRLayers",
    "CompositorNodeGlare",
    "CompositorNodeLensdist",
    "CompositorNodeComposite",
]
assert tree3.nodes[1].glare_type == "FOG_GLOW"
assert tree3.nodes[2].use_fit is True
assert tree3.nodes[2].inputs["Distortion"].default_value == 0.0
assert tree3.nodes[2].inputs["Dispersion"].default_value == 0.002

# 5. apply_compositor=False skips compositor setup
cam4 = make_cam()
tree4 = Tree(blender5=True)
sc4 = SimpleNamespace(render=SimpleNamespace(use_compositing=False), compositing_node_group=tree4)
mod.apply_camera_profile(sc4, cam4, "hasselblad-xcd-120-macro", apply_compositor=False)
assert cam4.data.sensor_width == 43.8
assert cam4.data.lens == 120.0
assert sc4.render.use_compositing is False
assert len(tree4.nodes) == 0

# 6. Respects scene["device_reel_screen_cam_emission"] (Glare threshold >= 1.15 * cam_emission)
class DictScene(dict):
    def __init__(self, render, **attrs):
        super().__init__()
        self.render = render
        for k, v in attrs.items():
            setattr(self, k, v)

# 6a. Blender 5.x: high cam_emission raises threshold above profile default (1.65)
cam5 = make_cam()
tree5 = Tree(blender5=True)
sc5 = DictScene(SimpleNamespace(use_compositing=False, compositor_device="CPU"), compositing_node_group=tree5)
sc5["device_reel_screen_cam_emission"] = 2.2
mod.apply_camera_profile(sc5, cam5, "cooke-s4-vision3")
assert abs(tree5.nodes[1].inputs["Threshold"].default_value - (1.15 * 2.2)) < 1e-6

# 6b. Blender 5.x: low cam_emission preserves higher profile default (1.8)
cam6 = make_cam()
tree6 = Tree(blender5=True)
sc6 = DictScene(SimpleNamespace(use_compositing=False, compositor_device="CPU"), compositing_node_group=tree6)
sc6["device_reel_screen_cam_emission"] = 0.6
mod.apply_camera_profile(sc6, cam6, "alexa35-master-macro")
assert tree6.nodes[1].inputs["Threshold"].default_value == 1.8

# 6c. Blender 4.x fallback also clamps attribute threshold >= 1.15 * cam_emission
cam7 = make_cam()
tree7 = Tree(blender5=False)
sc7 = DictScene(SimpleNamespace(use_compositing=False), use_nodes=False, node_tree=tree7)
sc7["device_reel_screen_cam_emission"] = 2.4
mod.apply_camera_profile(sc7, cam7, "leica-apo-75")
assert abs(tree7.nodes[1].threshold - (1.15 * 2.4)) < 1e-6
`;
    const run = spawnSync(python3!, ["-c", script], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  },
);
