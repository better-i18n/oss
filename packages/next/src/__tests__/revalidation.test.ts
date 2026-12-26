/**
 * A publish has to reach pages that are already cached (issue #203).
 *
 * Next.js only knows when to rebuild a page from the fetches made while
 * rendering it: their tags and their revalidate times. So every render has to
 * ask for the manifest, and every request has to carry the webhook's tag.
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revalidateTag = vi.fn();
const revalidatePath = vi.fn();

// Mock modules not available in test environment
vi.mock("react", () => ({ cache: (fn: () => unknown) => fn }));
vi.mock("next-intl/server", () => ({ getRequestConfig: (fn: unknown) => fn }));
vi.mock("next/headers", () => ({}));
vi.mock("next/cache", () => ({ revalidateTag, revalidatePath }));

// Import after mocks
const { clearManifestCache, clearMessagesCache } = await import("@better-i18n/core");
const { createNextI18nCore } = await import("../server.js");
const { createRevalidateHandler } = await import("../revalidate.js");

const CONFIG = { project: "acme/dashboard", defaultLocale: "en" };

type NextInit = RequestInit & { next?: { revalidate?: number; tags?: string[] } };

let published = 1;
let requests: { file: string; next: NextInit["next"] }[] = [];

const filesRequested = () => requests.map((request) => request.file);

beforeEach(() => {
  published = 1;
  requests = [];
  clearManifestCache();
  clearMessagesCache();
  vi.stubGlobal("fetch", async (input: string, init?: NextInit) => {
    const file = input.split("/").pop()!;
    requests.push({ file, next: init?.next });
    const lastModified = `2026-01-0${published}T00:00:00Z`;
    return Response.json(
      file === "manifest.json"
        ? {
            languages: [{ code: "en", name: "English", isSource: true }],
            files: { en: { lastModified } },
          }
        : { common: { hello: `version ${published}` } },
    );
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("publish → webhook → page", () => {
  it("tags the manifest and the messages, each with its own revalidate time", async () => {
    await createNextI18nCore(CONFIG).getMessages("en");

    expect(requests).toEqual([
      { file: "manifest.json", next: { revalidate: 3600, tags: ["i18n-messages"] } },
      { file: "translations.json", next: { revalidate: 5, tags: ["i18n-messages"] } },
    ]);
  });

  it("revalidates the tag the requests carry", async () => {
    const body = JSON.stringify({ eventType: "publish", timestamp: 1, data: {} });
    const signature = createHmac("sha256", "secret").update(body).digest("hex");

    const response = await createRevalidateHandler({ secret: "secret" })(
      new Request("https://acme.com/api/i18n/revalidate", {
        method: "POST",
        headers: { "x-better-i18n-signature": `sha256=${signature}` },
        body,
      }),
    );
    await createNextI18nCore(CONFIG).getMessages("en");

    expect(response.status).toBe(200);
    expect(requests[0]!.next!.tags).toContain(revalidateTag.mock.calls[0]![0]);
  });

  it("renders the new version right after a publish", async () => {
    const i18n = createNextI18nCore(CONFIG);
    await i18n.getMessages("en");

    published = 2;

    expect(await i18n.getMessages("en")).toEqual({ common: { hello: "version 2" } });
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

  it("keeps an explicit manifestCacheTtlMs", async () => {
    const i18n = createNextI18nCore({ ...CONFIG, manifestCacheTtlMs: 60_000 });
    await i18n.getLocales();
    await i18n.getLocales();

    expect(filesRequested()).toEqual(["manifest.json"]);
  });
});
