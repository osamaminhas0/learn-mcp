import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch";

// Better Auth is our OAuth 2.1 authorization server. This file only DESCRIBES it;
// it imports nothing from the Workers runtime, so Better Auth's schema CLI can load
// it too (see scripts/auth-schema.ts). src/auth.ts builds the real one from env.

/** The access-token claim that carries the company the user chose when connecting. */
export const ORG_CLAIM = "org_id";

// Step 16: least privilege per tool. Two scopes of our own: read-only tools need
// stockroom:read, every tool that changes something needs stockroom:write (src/server.ts).
// They are offered to every client next to the identity scopes, advertised in the
// protected-resource metadata and in the 401 challenge, so Claude and ChatGPT request them.
export const READ_SCOPE = "stockroom:read";
export const WRITE_SCOPE = "stockroom:write";
/** Every scope this authorization server issues. offline_access keeps refresh tokens working. */
export const OAUTH_SCOPES = ["openid", "profile", "email", "offline_access", READ_SCOPE, WRITE_SCOPE];

export interface AuthSettings {
  /** The public URL of this Worker, e.g. https://learn-mcp-step-19.<you>.workers.dev */
  baseURL: string;
  /** Signs cookies and the OAuth query that travels through the sign-in pages. */
  secret: string;
  /** Where Better Auth keeps users, sessions, companies and OAuth records: D1 in the Worker. */
  database: BetterAuthOptions["database"];
}

/** The resource every access token is bound to (RFC 8707): the /mcp URL. */
export const mcpResource = (baseURL: string) => `${baseURL}/mcp`;

/** Which companies a user belongs to, oldest first. */
type MembershipReader = (userId: string) => Promise<{ organizationId: string }[]>;
/** Creates a user's personal company with them as its admin. */
type CompanyCreator = (userId: string) => Promise<{ id: string }>;

export function createAuth({ baseURL, secret, database }: AuthSettings) {
  // The hooks run inside the auth instance but need its database adapter. They reach it
  // through this typed function, set once the instance exists, which also keeps
  // TypeScript from inferring the instance's type from itself.
  let membershipsOf: MembershipReader = async () => [];
  let createPersonalCompany: CompanyCreator = async () => {
    throw new Error("Auth is not ready yet.");
  };

  const auth = betterAuth({
    baseURL,
    secret,
    database,
    // Sign-in with email and password: it needs no third-party app to set up.
    // A production server would add email verification, or SSO (optional part of this step).
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    // The MCP docs say to turn off the JWT plugin's /token route: session JWTs share
    // the access tokens' signing key, so they must never be handed out.
    disabledPaths: ["/token"],

    databaseHooks: {
      session: {
        create: {
          // Runs whenever someone signs in (or signs up, which signs them in).
          // - First sign-in: the user has no company yet, so create a personal one with
          //   them as its admin. Nobody is ever signed in without a company.
          // - Every sign-in: start the session in the user's first company, so the
          //   company picker only appears for people who belong to more than one.
          // (A user "after create" hook would be too late: Better Auth runs it after
          // the sign-up's session already exists.)
          before: async (session) => {
            let [first] = await membershipsOf(session.userId);
            if (!first) {
              const org = await createPersonalCompany(session.userId);
              first = { organizationId: org.id };
            }
            return { data: { ...session, activeOrganizationId: first.organizationId } };
          },
        },
      },
    },

    plugins: [
      // Signs access tokens as JWTs and publishes the public keys at /api/auth/jwks.
      jwt({ disableSettingJwtHeader: true }),

      // Companies (tenants) and roles. The creator of a company is its "admin";
      // everyone added later is a "member" unless an admin promotes them.
      organization({ creatorRole: "admin" }),

      // The OAuth 2.1 authorization server for MCP. It IS the OAuth provider, so we
      // do not also add oauthProvider().
      mcp({
        resource: mcpResource(baseURL),
        // Step 16: the scopes a client may request (and the metadata advertises).
        scopes: OAUTH_SCOPES,
        loginPage: "/sign-in",
        consentPage: "/consent",
        // MCP clients are public clients, so a stolen refresh token could be replayed
        // inside a reuse window. Keep refresh-token rotation strict.
        refreshTokenReuseInterval: 0,
        // Only user sign-in (authorization code + PKCE) and refresh. No client_credentials:
        // every token must stand for a person, so we always know whose notes it may touch.
        grantTypes: ["authorization_code", "refresh_token"],

        // Dynamic Client Registration, only as the fallback the spec still allows
        // for clients that don't use Client ID Metadata Documents yet.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: OAUTH_SCOPES,

        // After sign-in, make sure a company is chosen. People with one company
        // never see this page; people with several pick one each time they connect.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, session, isContinuation }): Promise<boolean> => {
            // Read memberships by user ID: right after sign-up the new session's
            // cookie is not in this request yet, so a cookie-based API call would fail.
            const memberships = await membershipsOf(user.id);
            const active = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
            if (!memberships.some((m) => m.organizationId === active)) return true;
            return !isContinuation && memberships.length > 1;
          },
          // Consent is stored per company, and this value reaches the token below.
          consentReferenceId: ({ session }) => {
            const active = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
            if (!active) throw new APIError("BAD_REQUEST", { message: "Choose a company before connecting." });
            return active;
          },
        },

        // Put the chosen company in the signed access token. /mcp reads it from the
        // verified token, never from a tool argument.
        customAccessTokenClaims: ({ referenceId }) => ({ [ORG_CLAIM]: referenceId ?? null }),
      }),

      // Client ID Metadata Documents: the client's ID is an HTTPS URL to its own
      // description, fetched with a Workers-safe transport (see cimd-fetch.ts).
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });

  membershipsOf = async (userId) => {
    const { adapter } = await auth.$context;
    return adapter.findMany<{ organizationId: string }>({
      model: "member",
      where: [{ field: "userId", value: userId }],
      sortBy: { field: "createdAt", direction: "asc" },
    });
  };
  createPersonalCompany = async (userId) => {
    const { adapter } = await auth.$context;
    const user = await adapter.findOne<{ name: string; email: string }>({
      model: "user",
      where: [{ field: "id", value: userId }],
    });
    const org = await auth.api.createOrganization({
      body: {
        name: `${user?.name || user?.email || "My"}'s company`,
        slug: `personal-${userId.toLowerCase()}`,
        userId,
      },
    });
    if (!org) throw new Error("Could not create the personal company.");
    return { id: org.id };
  };
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
