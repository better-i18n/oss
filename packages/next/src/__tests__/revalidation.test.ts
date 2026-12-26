/**
 * A publish has to reach pages that are already cached (issue #203).
 *
 * Next.js only knows when to rebuild a page from the fetches made while
 * rendering it: their tags and their revalidate times. So every render has to
 * ask for the manifest, and every request has to carry the webhook's tag.
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Messages } from "@better-i18n/core";

const revalidateTag = vi.fn();

// Mock modules not available in test environment
vi.mock("react", async (importActual) => ({
  ...(await importActual<typeof import("react")>()),
  cache: (fn: () => unknown) => fn,
}));
vi.mock("next-intl/server", () => ({ getRequestConfig: (fn: unknown) => fn }));
vi.mock("next-intl/middleware", () => ({
  default:
    ({ locales }: { locales: string[] }) =>
    () =>
      locales,
}));
vi.mock("next/headers", () => ({}));
vi.mock("next/cache", () => ({ revalidateTag, revalidatePath: vi.fn() }));

// Import after mocks
const { clearManifestCache, clearMessagesCache, createI18nCore } =
  await import("@better-i18n/core");
const { normalizeConfig } = await import("../config.js");
const { createI18n } = await import("../index.js");
const { createNextI18nCore } = await import("../server.js");
const { createRevalidateHandler } = await import("../revalidate.js");

const CONFIG = { project: "acme/dashboard", defaultLocale: "en" };

type NextInit = RequestInit & {
  next?: { revalidate?: number; tags?: string[] };
};

let published = 1;
let namespaces: string[] | undefined;
let requests: { file: string; next: NextInit["next"]; cache?: RequestCache }[] =
  [];

const filesRequested = () => requests.map((request) => request.file);

beforeEach(() => {
  published = 1;
  namespaces = undefined;
  requests = [];
  clearManifestCache();
  clearMessagesCache();
  vi.stubGlobal("fetch", async (input: string, init?: NextInit) => {
    const file = input.replace(
      "https://cdn.better-i18n.com/acme/dashboard/",
      "",
    );
    requests.push({ file, next: init?.next, cache: init?.cache });
    const lastModified = `2026-01-0${published}T00:00:00Z`;
    return Response.json(
      file === "manifest.json"
        ? {
            languages: [{ code: "en", name: "English", isSource: true }],
            files: { en: { lastModified } },
            namespaces,
          }
        : { common: { hello: `version ${published}` } },
    );
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** Puts the Next.js data cache in front of the CDN: entries stay until their tag is revalidated. */
const withDataCache = () => {
  const cdn = fetch;
  const entries = new Map<string, { response: Response; tags: string[] }>();
  vi.stubGlobal("fetch", async (input: string, init?: NextInit) => {
    if (!entries.has(input)) {
      entries.set(input, {
        response: await cdn(input, init),
        tags: init?.next?.tags ?? [],
      });
    }
    return entries.get(input)!.response.clone();
  });
  revalidateTag.mockImplementation((tag: string) => {
    for (const [url, { tags }] of entries)
      if (tags.includes(tag)) entries.delete(url);
  });
};

const publish = async () => {
  published += 1;
  const body = JSON.stringify({
    eventType: "translations.published",
    timestamp: 1,
    data: { org: "acme", project: "dashboard", languages: ["en"] },
  });
  const signature = createHmac("sha256", "secret").update(body).digest("hex");
  const response = await createRevalidateHandler({ secret: "secret" })(
    new Request("https://acme.com/api/i18n/revalidate", {
      method: "POST",
      headers: { "x-better-i18n-signature": `sha256=${signature}` },
      body,
    }),
  );
  expect(response.status).toBe(200);
};

describe("publish → webhook → page", () => {
  it("shows every publish, also one right after another", async () => {
    withDataCache();
    const { requestConfig } = createI18n(CONFIG);
    const render = async () => {
      const { messages } = await requestConfig({
        requestLocale: Promise.resolve("en"),
      });
      return (messages as Messages).common!.hello;
    };

    expect(await render()).toBe("version 1");
    await publish();
    expect(await render()).toBe("version 2");
    await publish();
    expect(await render()).toBe("version 3");
  });

  it.each([
    [{}, 3600, 5],
    [{ manifestRevalidateSeconds: 60, messagesRevalidateSeconds: 10 }, 60, 10],
  ])(
    "tags the manifest and the messages, each with its own revalidate time %j",
    async (options, manifest, messages) => {
      await createNextI18nCore({ ...CONFIG, ...options }).getMessages("en");

      expect(requests).toEqual([
        {
          file: "manifest.json",
          next: { revalidate: manifest, tags: ["i18n-messages"] },
        },
        {
          file: "en/translations.json",
          next: { revalidate: messages, tags: ["i18n-messages"] },
        },
      ]);
    },
  );

  it("doesn't take a namespace called manifest for the manifest", async () => {
    namespaces = ["manifest"];
    await createNextI18nCore(CONFIG).getMessages("en", { namespaces });

    expect(requests.at(-1)).toMatchObject({
      file: "en/manifest.json",
      next: { revalidate: 5 },
    });
  });

  it("asks for the manifest in every render, even when renders overlap", async () => {
    await createNextI18nCore(CONFIG).getMessages("en");
    requests = [];

    await Promise.all([
      createNextI18nCore(CONFIG).getMessages("en"),
      createNextI18nCore(CONFIG).getMessages("en"),
    ]);

    expect(filesRequested()).toEqual(["manifest.json", "manifest.json"]);
  });
});

describe("manifest in memory", () => {
  it("stays for as long as an explicit manifestCacheTtlMs says", async () => {
    vi.useFakeTimers();
    const i18n = createI18n({ ...CONFIG, manifestCacheTtlMs: 60_000 });

    await i18n.getLocales();
    vi.advanceTimersByTime(59_000);
    await i18n.getLocales();
    expect(filesRequested()).toEqual(["manifest.json"]);

    vi.advanceTimersByTime(1_000);
    await i18n.getLocales();
    expect(filesRequested()).toEqual(["manifest.json", "manifest.json"]);
  });

  it("stays in the middleware, where Next.js has no data cache", async () => {
    const { middleware } = createI18n(CONFIG);

    expect(await middleware({} as never)).toEqual(["en"]);
    expect(await middleware({} as never)).toEqual(["en"]);
    expect(filesRequested()).toEqual(["manifest.json"]);
  });

  it("doesn't change the type or the values of createI18n().config", () => {
    const ttl: number = createI18n(CONFIG).config.manifestCacheTtlMs;

    expect(ttl).toBe(300_000);
  });

  it("stays in the browser", async () => {
    vi.stubGlobal("window", {});
    const i18n = createI18n(CONFIG);

    await i18n.getLocales();
    await i18n.getLocales();
    // What BetterI18nProvider and useManifestLanguages do with their config
    await createI18nCore(normalizeConfig(i18n.config)).getLocales();
    expect(filesRequested()).toEqual(["manifest.json"]);
  });
});
