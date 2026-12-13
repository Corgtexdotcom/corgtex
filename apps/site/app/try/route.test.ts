import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const readFile = vi.hoisted(() => vi.fn());
vi.mock("node:fs/promises", () => ({ readFile }));

const request = (suffix = "") => new Request("https://example.test/try" + suffix);

afterEach(() => {
  vi.unstubAllEnvs();
  readFile.mockReset();
});

describe("offline exercise", () => {
  it.each([undefined, "0", "true"])("keeps both formats closed for %s", async flag => {
    vi.stubEnv("CORGTEX_TRY", flag);
    for (const path of ["", "?download=1"]) {
      const response = await GET(request(path));
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toContain("no-store");
    }
    expect(readFile).not.toHaveBeenCalled();
  });

  it("serves identical bytes from the fixed file with no cookies or request parameters in the result", async () => {
    vi.stubEnv("CORGTEX_TRY", "1");
    const html = "<html lang='en'>Ari · €300</html>";
    readFile.mockResolvedValue(html);
    for (const download of [false, true]) {
      const response = await GET(request("?path=spoof&download=" + Number(download)));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(html);
      expect(readFile).toHaveBeenLastCalledWith(expect.stringMatching(/\.generated[/\\]Try-Corgtex\.html$/), "utf8");
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("content-security-policy")).toContain("connect-src 'none'");
      expect(response.headers.get("content-disposition")).toBe(download ? 'attachment; filename="Try-Corgtex.html"' : null);
    }
  });

  it("reports a missing artifact without revealing the filesystem or starting a live demo", async () => {
    vi.stubEnv("CORGTEX_TRY", "1");
    readFile.mockRejectedValue(new Error("filesystem detail"));
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("filesystem detail");
    expect(response.headers.get("location")).toBeNull();
  });
});
