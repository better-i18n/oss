import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearManifestCache, createI18nCore } from "../cdn";

const manifestFetch = () =>
  vi.fn(async () =>
    Response.json({ languages: [{ code: "en", name: "English", isSource: true }] }),
  );

const createCore = (fetchFn: typeof fetch, manifestCacheTtlMs?: number) =>
  createI18nCore({
    project: "acme/dashboard",
    defaultLocale: "en",
    manifestCacheTtlMs,
    fetch: fetchFn,
  });

describe("manifestCacheTtlMs", () => {
  beforeEach(() => {
    clearManifestCache();
  });

  it("shares one request between concurrent callers by default", async () => {
    const fetchFn = manifestFetch();
    const core = createCore(fetchFn as unknown as typeof fetch);

    await Promise.all([core.getManifest(), core.getManifest()]);
    await core.getManifest();

    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("0 sends every call to fetch, overlapping calls included", async () => {
    const fetchFn = manifestFetch();
    const core = createCore(fetchFn as unknown as typeof fetch, 0);

    await Promise.all([core.getManifest(), core.getManifest()]);
    await core.getManifest();

    expect(fetchFn).toHaveBeenCalledTimes(3);
  });
});
