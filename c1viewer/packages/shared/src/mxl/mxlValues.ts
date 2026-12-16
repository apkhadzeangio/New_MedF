import type { MxlArea, MxlFieldValue, MxlFieldValues } from "../print/printTypes.ts";

/** Shared value-resolution helpers for the 1C MOXCEL renderers. */

export function formatScalar(val: MxlFieldValue | undefined): string {
  return typeof val === "boolean" ? (val ? "☑" : "☐") : typeof val === "string" ? val : "";
}

export function buildLowerMap(values: MxlFieldValues): Map<string, string> {
  const m = new Map<string, string>();
  for (const k of Object.keys(values)) if (!m.has(k.toLowerCase())) m.set(k.toLowerCase(), k);
  return m;
}

export function lookupVal(name: string, values: MxlFieldValues, lower: Map<string, string>): MxlFieldValue | undefined {
  if (Object.prototype.hasOwnProperty.call(values, name)) return values[name];
  const ci = lower.get(name.toLowerCase());
  return ci !== undefined ? values[ci] : undefined;
}

export function findRepeatingItems(area: MxlArea, values: MxlFieldValues, lower: Map<string, string>): Record<string, string>[] | null {
  if (area.name === "_" && !Array.isArray(values["_"])) return null;
  const direct = lookupVal(area.name, values, lower);
  if (Array.isArray(direct) && direct.length > 0) return direct;
  if (area.name.endsWith("_ТЧ")) {
    const alias = lookupVal(area.name.slice(0, -3), values, lower);
    if (Array.isArray(alias) && alias.length > 0) return alias;
  }
  return null;
}

