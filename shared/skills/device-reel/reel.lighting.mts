// Shared loader, resolver, and validator for the opt-in screen-on lighting
// profiles catalog (`lighting.json` beside this file). Node built-ins only.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isObject, UsageError } from "./reel.cli.mts";

export type LightingPolarity = "dark" | "light" | "any";
export type LightingModePolarity = "dark" | "light";
export type LightingSide = "left" | "right";

export interface LightingModeSpec {
  exposure: number;
  worldRgb: [number, number, number];
  worldStrength: number;
  screenSpill: number;
}

export interface LightingScreenDefaults {
  baseColor: [number, number, number, number];
  roughness: number;
  specularIorLevel: number;
  coatWeight: number;
  coatIor: number;
  coatRoughness: number;
  targetCamEmission: number;
}

export interface LightingProfile {
  slug: string;
  label: string;
  polarity: LightingPolarity;
  defaultPolarity: LightingModePolarity;
  defaultSide: LightingSide;
  glareThresholdMultiplier: number;
  glareStrength: number;
  modes: Partial<Record<LightingModePolarity, LightingModeSpec>>;
  notes: string;
}

export interface LightingConfig {
  profile: LightingProfile;
  side: LightingSide;
  exposureBias: number;
  rim: number;
}

const LIGHTING_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "lighting.json",
);

const ALLOWED_SIDES: readonly LightingSide[] = ["left", "right"];
const ALLOWED_OBJECT_KEYS = new Set([
  "profile",
  "side",
  "exposure_bias",
  "rim",
]);

let cachedCatalog: Record<string, LightingProfile> | undefined;

/**
 * Loads and validates the lighting profile catalog from `lighting.json`.
 */
export function loadLightingProfiles(): Record<string, LightingProfile> {
  if (cachedCatalog) return cachedCatalog;
  const raw = JSON.parse(readFileSync(LIGHTING_PATH, "utf8")) as unknown;
  if (!isObject(raw) || raw.schemaVersion !== 1 || !isObject(raw.profiles)) {
    throw new UsageError(`invalid lighting catalog at ${LIGHTING_PATH}`);
  }
  const catalog: Record<string, LightingProfile> = {};
  for (const [slug, value] of Object.entries(raw.profiles)) {
    if (!isObject(value)) {
      throw new UsageError(
        `invalid lighting profile ${slug} in ${LIGHTING_PATH}`,
      );
    }
    catalog[slug] = {
      ...(value as unknown as Omit<LightingProfile, "slug">),
      slug,
    };
  }
  cachedCatalog = catalog;
  return catalog;
}

/**
 * Lists every available lighting profile slug in catalog order.
 */
export function lightingProfileSlugs(): string[] {
  return Object.keys(loadLightingProfiles());
}

/**
 * Checks whether a brief's optional `lighting` field (string slug or config
 * object `{ profile, side?, exposure_bias?, rim? }`) is well-formed.
 *
 * @param value The raw `brief.lighting` value.
 * @param path Field path prefix for problem messages.
 */
export function validateLightingField(
  value: unknown,
  path = "lighting",
): string[] {
  if (value === undefined) return [];
  const slugs = lightingProfileSlugs();
  const allowedText = `none or ${slugs.join(", ")}`;

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      trimmed !== "" &&
      trimmed.toLowerCase() !== "none" &&
      !slugs.includes(trimmed)
    ) {
      return [`${path}: unknown profile ${trimmed}; expected ${allowedText}`];
    }
    return [];
  }

  if (!isObject(value)) {
    return [
      `${path}: expected text (${allowedText}) or an object { profile, side?, exposure_bias?, rim? }`,
    ];
  }

  const problems: string[] = [];
  for (const key of Object.keys(value)) {
    if (!ALLOWED_OBJECT_KEYS.has(key)) {
      problems.push(
        `${path}.${key}: unknown field (expected profile, side, exposure_bias, or rim)`,
      );
    }
  }

  const rawProfile = value.profile;
  if (typeof rawProfile !== "string" || rawProfile.trim() === "") {
    problems.push(`${path}.profile: expected text (${allowedText})`);
  } else {
    const trimmed = rawProfile.trim();
    if (trimmed.toLowerCase() !== "none" && !slugs.includes(trimmed)) {
      problems.push(
        `${path}.profile: unknown profile ${trimmed}; expected ${allowedText}`,
      );
    }
  }

  if (value.side !== undefined) {
    if (
      typeof value.side !== "string" ||
      !ALLOWED_SIDES.includes(value.side as LightingSide)
    ) {
      problems.push(`${path}.side: expected left or right`);
    }
  }

  if (value.exposure_bias !== undefined) {
    const bias = value.exposure_bias;
    if (
      typeof bias !== "number" ||
      !Number.isFinite(bias) ||
      Math.abs(bias) > 4
    ) {
      problems.push(
        `${path}.exposure_bias: expected a finite number between -4 and 4`,
      );
    }
  }

  if (value.rim !== undefined) {
    const rim = value.rim;
    const validBool = typeof rim === "boolean";
    const validNum =
      typeof rim === "number" && Number.isFinite(rim) && rim >= 0 && rim <= 4;
    if (!validBool && !validNum) {
      problems.push(
        `${path}.rim: expected a boolean or a number between 0 and 4`,
      );
    }
  }

  return problems;
}

/**
 * Resolves a lighting profile slug or config object (`undefined`, `null`, `""`,
 * `"none"`, or `{ profile: "none" }` returns `null`). Throws `UsageError` when
 * the input is malformed or the slug is unknown.
 *
 * @param spec Lighting profile slug, config object, `"none"`, or empty/undefined.
 */
export function resolveLightingProfile(spec: unknown): LightingConfig | null {
  if (spec === undefined || spec === null) return null;

  const problems = validateLightingField(spec);
  if (problems.length > 0) {
    throw new UsageError(problems.join("; "));
  }

  const catalog = loadLightingProfiles();
  if (typeof spec === "string") {
    const normalized = spec.trim();
    if (normalized === "" || normalized.toLowerCase() === "none") return null;
    const profile = catalog[normalized];
    return {
      profile,
      side: profile.defaultSide,
      exposureBias: 0,
      rim: 1,
    };
  }

  const obj = spec as Record<string, unknown>;
  const normalized = (obj.profile as string).trim();
  if (normalized.toLowerCase() === "none") return null;
  const profile = catalog[normalized];

  const side = (obj.side as LightingSide | undefined) ?? profile.defaultSide;
  const exposureBias =
    (obj.exposure_bias as number | undefined) !== undefined
      ? (obj.exposure_bias as number)
      : 0;
  const rawRim = obj.rim;
  const rim =
    rawRim === undefined
      ? 1
      : typeof rawRim === "boolean"
        ? rawRim
          ? 1
          : 0
        : (rawRim as number);

  return { profile, side, exposureBias, rim };
}
