import createMiddleware from "next-intl/middleware";
import { NextRequest, NextResponse } from "next/server";
import { createI18nCore, createLogger, detectLocale } from "@better-i18n/core";
import type { I18nMiddlewareConfig } from "@better-i18n/core";

import { normalizeConfig } from "./config.js";
import { getLocales } from "./server.js";
import type { I18nConfig } from "./types.js";

/**
 * Context passed to the middleware callback (Clerk-style pattern)
 */
export interface MiddlewareContext {
  /** Detected locale from the request */
  locale: string;
  /**
   * Where the locale was resolved from, in priority order:
   * path > cookie > geo > header > default.
   */
  detectedFrom: "path" | "cookie" | "geo" | "header" | "default";
  /**
   * Whether the active locale is an *explicit* user choice — i.e. the
   * explicit-marker cookie (written only by `useSetLocale()`, never by this
   * middleware) is present. Use this to apply a tenant/org default ONLY when
   * the user has not deliberately picked a language:
   *
   * ```ts
   * if (!isExplicit && org.defaultLocale && locale !== org.defaultLocale) {
   *   return NextResponse.redirect(new URL(`/${org.defaultLocale}${rest}`, request.url));
   * }
   * ```
   */
  isExplicit: boolean;
  /** The i18n response with headers already set - can be modified */
  response: NextResponse;
}

/**
 * Callback function for Clerk-style middleware composition
 *
 * @param request - The incoming Next.js request
 * @param context - Contains locale and response from i18n middleware
 * @returns NextResponse to short-circuit (e.g., redirect), or void to continue with i18n response
 */
export type MiddlewareCallback = (
  request: NextRequest,
  context: MiddlewareContext
) => Promise<NextResponse | void> | NextResponse | void;

/**
 * Legacy Next-intl based middleware
 */
export const createI18nMiddleware = (config: I18nConfig) => {
  const normalized = normalizeConfig(config);
  const logger = createLogger(normalized, "middleware");

  return async function middleware(request: NextRequest) {
    // The Next.js data cache doesn't work in middleware. `normalized` has
    // manifestCacheTtlMs filled in, so the manifest is kept in memory instead.
    const locales = await getLocales(normalized);
    logger.debug("locales", locales);

    const handleI18nRouting = createMiddleware({
      locales,
      defaultLocale: normalized.defaultLocale,
      localePrefix: normalized.localePrefix,
    });

    return handleI18nRouting(request);
  };
};

export const createI18nProxy = createI18nMiddleware;

/**
 * Modern composable middleware for Better i18n (Clerk-style pattern)
 *
 * Delegates to next-intl's middleware internally to ensure full compatibility
 * with `getRequestConfig({ requestLocale })` while keeping our compose-friendly
 * API and custom locale detection options.
 *
 * @example Simple usage (no callback)
 * ```ts
 * export default createBetterI18nMiddleware({
 *   project: "acme/dashboard",
 *   defaultLocale: "en",
 *   localePrefix: "always",
 * });
 * ```
 *
 * @example With callback (Clerk-style - recommended for auth)
 * ```ts
 * export default createBetterI18nMiddleware({
 *   project: "acme/dashboard",
 *   defaultLocale: "en",
 *   localePrefix: "always",
 * }, async (request, { locale, response }) => {
 *   // Auth logic here - locale and response are available
 *   if (needsLogin) {
 *     return NextResponse.redirect(new URL(`/${locale}/login`, request.url));
 *   }
 *   // Return nothing = i18n response is used (headers preserved!)
 * });
 * ```
 */
export function createBetterI18nMiddleware(
  config: I18nMiddlewareConfig,
  callback?: MiddlewareCallback
) {
  const { project, defaultLocale, localePrefix = "as-needed", detection = {} } = config;

  const {
    cookie = true,
    browserLanguage = true,
    cookieName = "locale",
    cookieMaxAge = 31536000,
    explicitCookieName = `${cookieName}_explicit`,
  } = detection;

  // Create i18n core instance for CDN operations
  const i18nCore = createI18nCore({ project, defaultLocale });

  // Cache for next-intl middleware instance (recreate only when locales change)
  let cachedMiddleware: ReturnType<typeof createMiddleware> | null = null;
  let cachedLocalesKey: string | null = null;

  return async (request: NextRequest): Promise<NextResponse> => {
    // 1. Fetch available locales from CDN
    const availableLocales = await i18nCore.getLocales();

    // 2. Our custom locale detection
    // When localePrefix is "never", path has no locale segment — skip it
    const pathLocale =
      localePrefix === "never"
        ? null
        : request.nextUrl.pathname.split("/")[1];
    const cookieLocale = cookie ? request.cookies.get(cookieName)?.value : null;
    // Explicit marker: written only by useSetLocale() on the client, never by
    // this middleware. Presence => the user deliberately picked the locale.
    const isExplicit = cookie
      ? !!request.cookies.get(explicitCookieName)?.value
      : false;
    const headerLocale = browserLanguage
      ? request.headers.get("accept-language")?.split(",")[0]?.split("-")[0]
      : null;

    const result = detectLocale({
      project,
      defaultLocale,
      pathLocale,
      cookieLocale: cookieLocale || null,
      headerLocale,
      availableLocales,
    });

    const detectedLocale = result.locale;

    let response: NextResponse;

    if (localePrefix === "never") {
      // 3a. "never" mode: replicate next-intl's exact rewrite mechanism.
      // - new URL() instead of nextUrl.clone() — NextURL internal state breaks rewrite
      // - Headers via { request: { headers } } — response.headers don't reach page handler
      // - X-NEXT-INTL-LOCALE header — getRequestConfig reads this to determine locale

      const pathname = request.nextUrl.pathname;

      // Guard: if URL accidentally contains a locale prefix (e.g. /tr/about),
      // strip it and redirect — prevents double-prefix rewrite bug
      const firstSegment = pathname.split("/")[1];
      if (firstSegment && availableLocales.includes(firstSegment)) {
        const strippedPath = pathname.slice(firstSegment.length + 1) || "/";
        return NextResponse.redirect(
          new URL(`${strippedPath}${request.nextUrl.search}`, request.url)
        );
      }

      const rewriteUrl = new URL(
        `/${detectedLocale}${pathname}${request.nextUrl.search}`,
        request.url
      );
      const headers = new Headers(request.headers);
      headers.set("X-NEXT-INTL-LOCALE", detectedLocale);
      response = NextResponse.rewrite(rewriteUrl, { request: { headers } });
    } else {
      // 3b. URL-based modes: delegate to next-intl middleware for routing,
      // then inject x-better-i18n-locale as a REQUEST header so it's available
      // via headers() in server components (getRequestConfig fallback).
      const localesKey = availableLocales.join(",");
      if (!cachedMiddleware || cachedLocalesKey !== localesKey) {
        cachedMiddleware = createMiddleware({
          locales: availableLocales,
          defaultLocale,
          localePrefix,
        });
        cachedLocalesKey = localesKey;
      }
      const intlResponse = cachedMiddleware(request);

      if (intlResponse.status >= 300) {
        // Redirect — pass through as-is, no header injection needed
        response = intlResponse;
      } else {
        // Non-redirect: wrap with request headers so server components can
        // read the locale via headers() when requestLocale is undefined
        const requestHeaders = new Headers(request.headers);
        requestHeaders.set("x-better-i18n-locale", detectedLocale);
        response = NextResponse.next({ request: { headers: requestHeaders } });

        // Preserve response headers and cookies from next-intl middleware
        intlResponse.headers.forEach((value, key) => {
          response.headers.set(key, value);
        });
        intlResponse.cookies.getAll().forEach((c) => {
          response.cookies.set(c.name, c.value);
        });
      }
    }

    // 4. Add x-locale response header for backwards compatibility
    response.headers.set("x-locale", detectedLocale);

    // 5. Set our custom cookie if needed
    if (cookie && result.shouldSetCookie) {
      response.cookies.set(cookieName, detectedLocale, {
        path: "/",
        maxAge: cookieMaxAge,
        sameSite: "lax",
      });
    }

    // 6. If callback provided, execute it (Clerk-style)
    if (callback) {
      const callbackResult = await callback(request, {
        locale: detectedLocale,
        detectedFrom: result.detectedFrom,
        isExplicit,
        response,
      });

      // If callback returns a response (e.g., redirect), use it
      if (callbackResult) {
        return callbackResult;
      }
    }

    // 7. Return the response
    return response;
  };
}

/**
 * Helper to compose multiple Next.js middleware
 *
 * @deprecated Use `createBetterI18nMiddleware` with a callback instead (Clerk-style pattern).
 * The callback approach is more reliable and gives you access to the detected locale.
 *
 * @example Migration
 * ```ts
 * // Before (deprecated):
 * export default composeMiddleware(i18nMiddleware, authMiddleware);
 *
 * // After (recommended):
 * export default createBetterI18nMiddleware(config, async (req, { locale, response }) => {
 *   // Auth logic here
 * });
 * ```
 *
 * @see https://github.com/better-i18n/better-i18n#middleware-composition
 */
export function composeMiddleware(
  ...middlewares: Array<(req: NextRequest) => Promise<NextResponse>>
) {
  if (process.env.NODE_ENV === "development") {
    console.warn(
      "[@better-i18n/next] composeMiddleware is deprecated. " +
        "Use createBetterI18nMiddleware with a callback instead. " +
        "See: https://github.com/better-i18n/better-i18n#middleware-composition"
    );
  }

  return async (request: NextRequest): Promise<NextResponse> => {
    const finalResponse = NextResponse.next();

    for (const middleware of middlewares) {
      const response = await middleware(request);

      // Short-circuit on redirect/rewrite (status >= 300)
      if (response.status >= 300) {
        return response;
      }

      // Merge headers from this middleware into the final response
      response.headers.forEach((value, key) => {
        finalResponse.headers.set(key, value);
      });

      // Merge cookies from this middleware into the final response
      response.cookies.getAll().forEach((cookie) => {
        finalResponse.cookies.set(cookie.name, cookie.value, {
          ...cookie,
        });
      });
    }

    return finalResponse;
  };
}
