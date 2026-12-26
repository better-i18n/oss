import {
  parseProject,
  getProjectBaseUrl as coreGetProjectBaseUrl,
  normalizeConfig as coreNormalizeConfig,
} from "@better-i18n/core";
import type { I18nConfig, NormalizedConfig } from "./types.js";

/** Cache tag on every CDN request. The publish webhook revalidates it. */
export const MESSAGES_CACHE_TAG = "i18n-messages";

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

  const coreConfig = coreNormalizeConfig({
    ...coreFields,
    // In production the Next.js data cache already holds the manifest. A copy in
    // memory would hide the publish from a page that re-renders after the webhook,
    // and a page rendered without a fetch has no tag and no revalidate time left.
    manifestCacheTtlMs: coreFields.manifestCacheTtlMs ?? (isDevMode() ? undefined : 0),
  });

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
