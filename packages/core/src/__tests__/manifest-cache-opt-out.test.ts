import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearManifestCache, createI18nCore } from "../cdn";

/** A core whose CDN always answers with the locale `code`. */
const createCore = (code: string, manifestCacheTtlMs?: number) => {
  const fetchFn = vi.fn<typeof fetch>(async () =>
    Response.json({ languages: [{ code, name: code, isSource: true }] }),
  );
  const core = createI18nCore({
    project: "acme/dashboard",
    defaultLocale: "en",
    manifestCacheTtlMs,
    fetch: fetchFn,
  });
  return { fetchFn, getLocales: core.getLocales };
};

describe("manifestCacheTtlMs", () => {
  beforeEach(() => {
    clearManifestCache();
  });

  it("shares one request between concurrent callers by default", async () => {
    const { fetchFn, getLocales } = createCore("en");

    await Promise.all([getLocales(), getLocales()]);
    await getLocales();

    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("0 sends every call to fetch, overlapping calls included", async () => {
    const { fetchFn, getLocales } = createCore("en", 0);

    await Promise.all([getLocales(), getLocales()]);
    await getLocales();

    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("0 leaves the copy and the request of another instance alone", async () => {
    const cached = createCore("cached");
    const direct = createCore("direct", 0);

    expect(
      await Promise.all([
        cached.getLocales(),
        direct.getLocales(),
        cached.getLocales(),
      ]),
    ).toEqual([["cached"], ["direct"], ["cached"]]);
    expect(await direct.getLocales()).toEqual(["direct"]);
    expect(await cached.getLocales()).toEqual(["cached"]);
    expect(cached.fetchFn).toHaveBeenCalledTimes(1);
  });
});
