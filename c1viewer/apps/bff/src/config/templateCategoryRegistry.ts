import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DOCUMENT_CATEGORIES_GE,
  type DocumentCategoryGe,
} from "@1c-to-1r/shared";

const VALID_CATEGORIES = new Set<string>(DOCUMENT_CATEGORIES_GE);
const ALWAYS_HIDDEN_TEMPLATES = new Set<string>([
  "სატესტოო",
  "სატესტო",
  "სატესტო არითმოლოგია",
]);

export function normalizeTemplateName(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\s+/g, " ").trim();
}

export type TemplateClassificationResult =
  | { hidden: true }
  | { hidden: false; category: DocumentCategoryGe };

export interface TemplateCategoryLogger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

const defaultLogger: TemplateCategoryLogger = {
  info: msg => console.info(msg),
  warn: msg => console.warn(msg),
  error: msg => console.error(msg),
};

export function defaultTemplateCategoriesPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../../config/template-categories.json");
}

export class TemplateCategoryRegistry {
  private readonly configPath: string;
  private readonly logger: TemplateCategoryLogger;
  private categoryMap = new Map<string, DocumentCategoryGe>();
  private hiddenSet = new Set<string>(ALWAYS_HIDDEN_TEMPLATES);
  private readonly warnedUnmapped = new Set<string>();
  private watcher: fs.FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;

  constructor(
    configPath: string = defaultTemplateCategoriesPath(),
    logger: TemplateCategoryLogger = defaultLogger
  ) {
    this.configPath = path.resolve(configPath);
    this.logger = logger;
    this.reload();
  }

  reload(): void {
    const raw = fs.readFileSync(this.configPath, "utf8");
    const rootParsed = JSON.parse(raw) as Record<string, unknown>;
    if (!rootParsed || typeof rootParsed !== "object" || Array.isArray(rootParsed)) {
      throw new Error("template-categories.json must be a JSON object");
    }
    const sourceObj =
      rootParsed.map &&
      typeof rootParsed.map === "object" &&
      !Array.isArray(rootParsed.map)
        ? (rootParsed.map as Record<string, unknown>)
        : rootParsed;

    const nextMap = new Map<string, DocumentCategoryGe>();
    const nextHidden = new Set<string>(ALWAYS_HIDDEN_TEMPLATES);

    for (const [rawKey, rawVal] of Object.entries(sourceObj)) {
      if (rawKey === "_comment" || rawKey === "version") continue;
      const key = normalizeTemplateName(rawKey);
      if (!key || key === "(no template)") continue;
      if (nextHidden.has(key) || rawVal === "HIDDEN" || rawVal === null) {
        nextHidden.add(key);
        continue;
      }
      if (typeof rawVal === "string" && VALID_CATEGORIES.has(rawVal)) {
        nextMap.set(key, rawVal as DocumentCategoryGe);
      } else {
        this.logger.warn(
          `[TemplateCategories] Invalid category "${String(rawVal)}" for template "${key}" — ignored`
        );
      }
    }

    this.categoryMap = nextMap;
    this.hiddenSet = nextHidden;
    this.warnedUnmapped.clear();
  }

  /**
   * Watches `apps/bff/config/` so edits or atomic editor saves to `template-categories.json`
   * apply immediately without restarting BFF.
   */
  startWatching(): void {
    if (this.watcher) return;
    const dir = path.dirname(this.configPath);
    const targetFile = path.basename(this.configPath);

    this.watcher = fs.watch(dir, (_eventType, filename) => {
      if (filename && filename !== targetFile) return;
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        try {
          if (!fs.existsSync(this.configPath)) return;
          this.reload();
          this.logger.info(
            `[TemplateCategories] Hot-reloaded ${this.categoryMap.size} mappings from ${targetFile}`
          );
        } catch (err) {
          this.logger.error(
            `[TemplateCategories] Hot-reload failed (keeping previous valid mapping): ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }, 80);
      this.debounceTimer.unref?.();
    });
    this.watcher.unref?.();
  }

  stopWatching(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }

  isHidden(rawTemplateName: string | null | undefined): boolean {
    const key = normalizeTemplateName(rawTemplateName);
    return this.hiddenSet.has(key);
  }

  /**
   * Determines document visibility and category:
   * - Hidden test templates ("სატესტოო", etc.) -> `{ hidden: true }`
   * - `isLab === true` -> always `"ლაბორატორია"`
   * - Present in JSON -> mapped category
   * - Missing from JSON -> `"სხვა"` (never `"ოქმი"`) + warn once in log
   */
  classify(
    rawTemplateName: string | null | undefined,
    isLab: boolean
  ): TemplateClassificationResult {
    const key = normalizeTemplateName(rawTemplateName);

    if (this.hiddenSet.has(key)) {
      return { hidden: true };
    }

    if (isLab) {
      return { hidden: false, category: "ლაბორატორია" };
    }

    const mapped = key ? this.categoryMap.get(key) : undefined;
    if (mapped) {
      return { hidden: false, category: mapped };
    }

    const warnKey = key || "(ცარიელი შაბლონი)";
    if (!this.warnedUnmapped.has(warnKey)) {
      this.warnedUnmapped.add(warnKey);
      this.logger.warn(
        `[TemplateCategories] Unmapped template "${warnKey}" -> defaulted to "სხვა"`
      );
    }

    return { hidden: false, category: "სხვა" };
  }
}
