import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource, isForbiddenHost } from "../src/cimd-fetch";

// The client chooses the URL we fetch for its metadata document, so this fetcher
// is a server-side request forgery boundary. These tests pin down its rules.

const DOC = "https://client.example.com/oauth/client.json";

function stubFetch(response: Response) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
}

afterEach(() => vi.restoreAllMocks());

describe("client metadata fetcher", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    it(`hands back a ${status} redirect without following it`, async () => {
      const spy = stubFetch(new Response(null, { status, headers: { location: "http://169.254.169.254/latest/meta-data" } }));
      const response = await fetchClientMetadataResource(DOC);
      expect(response.status).toBe(status);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][1]?.redirect).toBe("manual");
    });
  }

  it("lets 304 Not Modified through, for cached-document revalidation", async () => {
    stubFetch(new Response(null, { status: 304, headers: { etag: '"v1"' } }));
    const response = await fetchClientMetadataResource(DOC, { headers: { "if-none-match": '"v1"' } });
    expect(response.status).toBe(304);
  });

  it("returns a normal document", async () => {
    stubFetch(Response.json({ client_id: DOC, client_name: "Test" }));
    const response = await fetchClientMetadataResource(DOC);
    expect(await response.json()).toMatchObject({ client_name: "Test" });
  });

  it("refuses a document over 64 KB", async () => {
    stubFetch(new Response("x".repeat(70 * 1024)));
    await expect(fetchClientMetadataResource(DOC)).rejects.toThrow("64 KB");
  });

  it("refuses http, other ports and credentials in the URL, before fetching", async () => {
    const spy = stubFetch(new Response("{}"));
    await expect(fetchClientMetadataResource("http://client.example.com/c.json")).rejects.toThrow("https");
    await expect(fetchClientMetadataResource("https://client.example.com:8443/c.json")).rejects.toThrow("https");
    await expect(fetchClientMetadataResource("https://user:pw@client.example.com/c.json")).rejects.toThrow("https");
    expect(spy).not.toHaveBeenCalled();
  });

  it("refuses internal hosts, before fetching", async () => {
    const spy = stubFetch(new Response("{}"));
    for (const host of ["localhost", "127.0.0.1", "10.0.0.5", "169.254.169.254", "192.168.1.1", "172.20.0.1", "[::1]", "printer.local"]) {
      await expect(fetchClientMetadataResource(`https://${host}/c.json`)).rejects.toThrow("internal host");
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("allows ordinary public hosts", () => {
    expect(isForbiddenHost("chatgpt.com")).toBe(false);
    expect(isForbiddenHost("claude.ai")).toBe(false);
    expect(isForbiddenHost("8.8.8.8")).toBe(false);
  });
});
