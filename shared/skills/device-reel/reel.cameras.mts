// Shared loader and resolver for the opt-in camera+lens optical profiles
// catalog (`cameras.json` beside this file). Node built-ins only.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isObject, UsageError } from "./reel.cli.mts";

export interface CameraGlareSpec {
  threshold: number;
  strength: number;
  smoothness: number;
  size: number;
}

export type CameraGrainSpec =
  | { kind: "luma"; strength: number }
  | { kind: "clumped"; noiseStrength: number; opacity: number };

export interface CameraProfile {
  slug: string;
  label: string;
  sensorWidthMm: number;
  lensMm: number;
  mfdM: number;
  fstop: number;
  blades: number;
  glare: CameraGlareSpec;
  dispersion: number;
  vignetteAngle: number;
  grain: CameraGrainSpec;
  notes: string;
}

const CAMERAS_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "cameras.json",
);

let cachedCatalog: Record<string, CameraProfile> | undefined;

/**
 * Loads and validates the camera profile catalog from `cameras.json`.
 */
export function loadCameraProfiles(): Record<string, CameraProfile> {
  if (cachedCatalog) return cachedCatalog;
  const raw = JSON.parse(readFileSync(CAMERAS_PATH, "utf8")) as unknown;
  if (!isObject(raw) || raw.schemaVersion !== 1 || !isObject(raw.profiles)) {
    throw new UsageError(`invalid camera catalog at ${CAMERAS_PATH}`);
  }
  const catalog: Record<string, CameraProfile> = {};
  for (const [slug, value] of Object.entries(raw.profiles)) {
    if (!isObject(value)) {
      throw new UsageError(`invalid camera profile ${slug} in ${CAMERAS_PATH}`);
    }
    catalog[slug] = {
      ...(value as unknown as Omit<CameraProfile, "slug">),
      slug,
    };
  }
  cachedCatalog = catalog;
  return catalog;
}

/**
 * Lists every available camera profile slug in catalog order.
 */
export function cameraProfileSlugs(): string[] {
  return Object.keys(loadCameraProfiles());
}

/**
 * Resolves a camera profile slug (`undefined`, `""`, or `"none"` returns `null`).
 * Throws `UsageError` when the slug is not in `cameras.json`.
 *
 * @param slug Camera profile slug, `"none"`, or empty/undefined.
 */
export function resolveCameraProfile(
  slug: string | undefined | null,
): CameraProfile | null {
  if (slug === undefined || slug === null) return null;
  const normalized = slug.trim();
  if (normalized === "" || normalized.toLowerCase() === "none") return null;
  const catalog = loadCameraProfiles();
  const profile = catalog[normalized];
  if (!profile) {
    const slugs = Object.keys(catalog).join(", ");
    throw new UsageError(
      `unknown camera profile ${JSON.stringify(slug)}; expected none or one of: ${slugs}`,
    );
  }
  return profile;
}
