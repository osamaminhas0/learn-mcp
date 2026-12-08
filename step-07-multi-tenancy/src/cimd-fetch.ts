import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// The Client ID Metadata Document plugin fetches a URL that the CLIENT chose (its
// client_id), so the fetch is a server-side request forgery risk. Better Auth's
// bundled transport uses Node's DNS and sockets, which Workers don't have, so this
// is our Workers version.
//
// What it guarantees:
// - HTTPS only, on the default port, with no credentials in the URL.
// - No obviously internal hosts (localhost, IP literals in private or special ranges).
//   Workers' outbound fetch can't reach private networks anyway, but we refuse
//   them before asking.
// - Redirects are NEVER followed: a 301, 302, 303, 307 or 308 is handed back
//   unfollowed, so the plugin treats it as a failed fetch. 304 Not Modified passes
//   through, because the plugin revalidates a cached document with If-None-Match.
// - A 5 second timeout and a 64 KB size cap, so a slow or huge document can't tie
//   up the Worker.
//
// What it can't do on Workers: resolve DNS once and pin the address. Cloudflare's
// network makes the connection, and it never routes to private addresses.

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 64 * 1024;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** True for hosts we must never fetch: loopback, private, link-local and similar. */
export function isForbiddenHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  // IPv6 literals: refuse them all. A real client publishes its document on a domain name.
  if (host.includes(":")) return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 || // this network, private, loopback, multicast and reserved
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, including cloud metadata services
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) // benchmarking
  );
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) {
    throw new Error(`Refusing to fetch client metadata from ${url.origin}: only https on the default port is allowed.`);
  }
  if (isForbiddenHost(url.hostname)) {
    throw new Error(`Refusing to fetch client metadata from the internal host ${url.hostname}.`);
  }

  const signals = [AbortSignal.timeout(TIMEOUT_MS)];
  if (init?.signal) signals.push(init.signal);

  const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.any(signals) });

  // Hand redirects back without following them, and without their body.
  if (REDIRECTS.has(response.status)) {
    return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  // 304 (and any other empty answer) passes through untouched.
  if (response.body === null) return response;

  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_BYTES) throw new Error("Client metadata document is larger than 64 KB.");
  const body = await response.arrayBuffer();
  if (body.byteLength > MAX_BYTES) throw new Error("Client metadata document is larger than 64 KB.");
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
};
