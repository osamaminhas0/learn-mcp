import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { auth } from "./auth";

// The three small pages the OAuth flow sends a person to when they connect the
// server from Claude or ChatGPT: sign in, pick a company, approve the app.
//
// Better Auth hands each page a SIGNED copy of the original authorize request in
// the URL. The page sends it back as `oauth_query` and Better Auth checks the
// signature before it continues, so nobody can swap the redirect_uri on the way.
// Our pages add no query parameters of their own, so the whole query string is
// the signed query.

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(title: string, body: string, script = ""): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Stockroom Inventory</title>
<style>
  body{font-family:system-ui,sans-serif;max-width:26rem;margin:3rem auto;padding:0 1rem;color:#1f2937}
  h1{font-size:1.4rem} label{display:block;margin:.8rem 0 .2rem} input{width:100%;padding:.5rem;box-sizing:border-box}
  button{margin:.8rem .4rem 0 0;padding:.5rem 1rem;cursor:pointer} .muted{color:#6b7280;font-size:.9rem}
  .error{color:#b91c1c} ul{padding-left:1.2rem} code{background:#f3f4f6;padding:0 .2rem}
</style></head><body><h1>${esc(title)}</h1>${body}
<script>
const oauthQuery = location.search.slice(1);
async function post(path, body) {
  const res = await fetch("/api/auth" + path, {
    method: "POST", credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, oauth_query: oauthQuery }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || "Something went wrong (" + res.status + ").");
  return data;
}
function show(err) { document.getElementById("error").textContent = err.message; }
${script}
</script></body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // The pages run only our own inline script and talk only to this origin.
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
      "Cache-Control": "no-store",
    },
  });
}

/** True when the URL carries a valid, unexpired signed authorize request. */
async function signedQuery(request: Request): Promise<URLSearchParams | null> {
  const query = new URL(request.url).search.slice(1);
  if (!query) return null;
  const { secret } = await auth.$context;
  return (await verifyOAuthQueryParams(query, secret)) ? new URLSearchParams(query) : null;
}

const expired = () =>
  page("Link expired", `<p>This sign-in link is invalid or has expired. Go back to Claude or ChatGPT and connect the server again.</p>`);

/** /sign-in: email and password, with a "create account" button for first-timers. */
export async function signInPage(request: Request): Promise<Response> {
  if (!(await signedQuery(request))) return expired();
  return page(
    "Sign in to Stockroom Inventory",
    `<p class="muted">Sign in to connect your Stockroom Inventory stock and purchasing data to your AI app. New here? Fill in your name too and choose "Create account".</p>
<form id="form">
  <label for="name">Name (only for a new account)</label><input id="name" autocomplete="name">
  <label for="email">Email</label><input id="email" type="email" required autocomplete="email">
  <label for="password">Password (at least 10 characters)</label><input id="password" type="password" required minlength="10" autocomplete="current-password">
  <button type="submit" id="signin">Sign in</button><button type="button" id="signup">Create account</button>
</form><p id="error" class="error"></p>`,
    `const v = (id) => document.getElementById(id).value;
async function go(path, body) {
  try { const data = await post(path, body); if (data.url) location.href = data.url; else location.reload(); }
  catch (e) { show(e); }
}
document.getElementById("form").addEventListener("submit", (e) => { e.preventDefault(); go("/sign-in/email", { email: v("email"), password: v("password") }); });
document.getElementById("signup").addEventListener("click", () => {
  if (!v("name")) return show(new Error("Enter your name to create an account."));
  go("/sign-up/email", { name: v("name"), email: v("email"), password: v("password") });
});`,
  );
}

/** /select-company: for people in more than one company. The choice ends up in the token. */
export async function selectCompanyPage(request: Request): Promise<Response> {
  if (!(await signedQuery(request))) return expired();
  const orgs = await auth.api.listOrganizations({ headers: request.headers }).catch(() => null);
  if (!orgs) return page("Please sign in", `<p>Your session has ended. Go back to your AI app and connect again.</p>`);
  const items = orgs
    .map((o) => `<li><button data-id="${esc(o.id)}">${esc(o.name)}</button></li>`)
    .join("");
  return page(
    "Choose a company",
    `<p class="muted">The AI app will work with this company's data until you connect again.</p><ul>${items}</ul><p id="error" class="error"></p>`,
    `document.querySelectorAll("button[data-id]").forEach((b) => b.addEventListener("click", async () => {
  try {
    await post("/organization/set-active", { organizationId: b.dataset.id });
    const data = await post("/oauth2/continue", { postLogin: true });
    if (data.url) location.href = data.url;
  } catch (e) { show(e); }
}));`,
  );
}

/** /consent: shows who is asking and where the answer goes, then accept or deny. */
export async function consentPage(request: Request): Promise<Response> {
  const query = await signedQuery(request);
  if (!query) return expired();
  const clientId = query.get("client_id") ?? "";
  const client = await auth.api
    .getOAuthClientPublic({ query: { client_id: clientId }, headers: request.headers })
    .catch(() => null);
  if (!client) return page("Unknown app", `<p>This app is not registered, or your session has ended. Connect again from your AI app.</p>`);

  // The client chose its own name, so show it as a claim, plus hosts the user can check.
  const hostOf = (u: string) => {
    try { return new URL(u).host || u; } catch { return u; }
  };
  const redirectUri = query.get("redirect_uri") ?? "";
  const scopes = (query.get("scope") ?? "").split(" ").filter(Boolean);
  const name = (client as { client_name?: string }).client_name ?? "An app";
  return page(
    "Allow access?",
    `<p><strong>${esc(name)}</strong> (it says so itself) wants to use your Stockroom Inventory data for the company you chose.</p>
<ul>
  ${clientId.startsWith("https://") ? `<li>App identity: <code>${esc(hostOf(clientId))}</code></li>` : ""}
  <li>Answer goes to: <code>${esc(hostOf(redirectUri))}</code></li>
  <li>Permissions: ${scopes.map((s) => `<code>${esc(s)}</code>`).join(" ") || "none"}</li>
</ul>
<button id="allow">Allow</button><button id="deny">Deny</button><p id="error" class="error"></p>`,
    `async function answer(accept) {
  try { const data = await post("/oauth2/consent", { accept }); if (data.url) location.href = data.url; }
  catch (e) { show(e); }
}
document.getElementById("allow").addEventListener("click", () => answer(true));
document.getElementById("deny").addEventListener("click", () => answer(false));`,
  );
}

/**
 * /accept-invitation?id=...: a signed-in page where an invited person joins the
 * company. Better Auth's accept endpoint checks that the signed-in user's email
 * is the invited email, and that the invitation is pending and not expired.
 * This page shows nothing about the company until then.
 */
export async function acceptInvitationPage(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return page("Invalid link", `<p>This invitation link is not valid. Ask your admin for a new one.</p>`);
  const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
  const signedIn = session
    ? `<p>Signed in as <strong>${esc(session.user.email)}</strong>. The invitation must be for this email.</p><button id="accept">Accept invitation</button>`
    : `<p class="muted">Sign in (or create an account) with the email the invitation was sent to.</p>
<form id="form">
  <label for="name">Name (only for a new account)</label><input id="name" autocomplete="name">
  <label for="email">Email</label><input id="email" type="email" required autocomplete="email">
  <label for="password">Password (at least 10 characters)</label><input id="password" type="password" required minlength="10" autocomplete="current-password">
  <button type="submit">Sign in</button><button type="button" id="signup">Create account</button>
</form>`;
  return page(
    "Join a company on Stockroom Inventory",
    `${signedIn}<p id="error" class="error"></p><p id="done"></p>`,
    `const invitationId = ${JSON.stringify(id)};
const v = (id) => document.getElementById(id).value;
async function signIn(path, body) { try { await post(path, body); location.reload(); } catch (e) { show(e); } }
const form = document.getElementById("form");
if (form) {
  form.addEventListener("submit", (e) => { e.preventDefault(); signIn("/sign-in/email", { email: v("email"), password: v("password") }); });
  document.getElementById("signup").addEventListener("click", () => {
    if (!v("name")) return show(new Error("Enter your name to create an account."));
    signIn("/sign-up/email", { name: v("name"), email: v("email"), password: v("password") });
  });
}
const accept = document.getElementById("accept");
if (accept) accept.addEventListener("click", async () => {
  try {
    await post("/organization/accept-invitation", { invitationId });
    accept.remove();
    document.getElementById("done").textContent = "You have joined the company. In Claude or ChatGPT, disconnect and connect the server again, then choose this company.";
  } catch (e) { show(e); }
});`,
  );
}
