import {
  parseProject,
  getProjectBaseUrl as coreGetProjectBaseUrl,
  normalizeConfig as coreNormalizeConfig,
} from "@better-i18n/core";
import type { I18nConfig, NormalizedConfig } from "./types.js";

/** Cache tag on the CDN requests of pages. The publish webhook revalidates it. */
export const MESSAGES_CACHE_TAG = "i18n-messages";

/** Pages rendered in production are the only place with the Next.js data cache. */
export const hasDataCache = (): boolean =>
  typeof window === "undefined" && !isDevMode();

/**
 * Detect development mode from NODE_ENV.
 * In dev, ISR revalidation is set to 0 so translations always fetch fresh.
 */
const isDevMode = (): boolean => {
  try {
    return (
      typeof process !== "undefined" &&
      process.env?.NODE_ENV === "development"
    );
  } catch {
    return false;
  }
};

// Re-export parseProject from core
export { parseProject };

/**
 * Normalize Next.js i18n config with defaults
 */
export const normalizeConfig = (config: I18nConfig): NormalizedConfig => {
  // Destructure Next.js-specific fields, pass the rest to core as-is.
  // This way, when core adds new fields, this file doesn't need updating.
  const {
    localePrefix,
    cookieName,
    explicitCookieName,
    manifestRevalidateSeconds,
    messagesRevalidateSeconds,
    timeZone,
    ...coreFields
  } = config;

  const coreConfig = coreNormalizeConfig(coreFields);

  const resolvedCookieName = cookieName ?? "locale";

  return {
    ...coreConfig,
    localePrefix: localePrefix ?? "as-needed",
    cookieName: resolvedCookieName,
    explicitCookieName: explicitCookieName ?? `${resolvedCookieName}_explicit`,
    manifestRevalidateSeconds: manifestRevalidateSeconds ?? (isDevMode() ? 0 : 3600),
    messagesRevalidateSeconds: messagesRevalidateSeconds ?? (isDevMode() ? 0 : 5),
    timeZone,
  };
};

/**
 * Get the project base URL on CDN
 */
export const getProjectBaseUrl = (config: NormalizedConfig): string =>
  coreGetProjectBaseUrl(config);
