import { auth, BASE_URL } from "./auth";
import { storedRole, type Role, type TenantContext } from "./tenant";

// Inviting and removing people. Better Auth's organization endpoints expect a
// signed-in BROWSER session, not the connector's OAuth token, so these write
// through Better Auth's own database adapter instead, always inside the caller's
// company (ctx.orgId), and the tools check the manager role before calling them.

export class MemberProblem extends Error {}

const INVITE_DAYS = 2;

type Ctx = Pick<TenantContext, "orgId" | "userId">;

async function adapter() {
  return (await auth.$context).adapter;
}

interface MemberRow {
  id: string;
  userId: string;
  role: string;
}


/** The member row for an email, in THIS company only. */
async function memberByEmail(ctx: Ctx, email: string): Promise<(MemberRow & { email: string }) | null> {
  const db = await adapter();
  const user = await db.findOne<{ id: string; email: string }>({ model: "user", where: [{ field: "email", value: email.toLowerCase() }] });
  if (!user) return null;
  const member = await db.findOne<MemberRow>({
    model: "member",
    where: [
      { field: "organizationId", value: ctx.orgId },
      { field: "userId", value: user.id },
    ],
  });
  return member ? { ...member, email: user.email } : null;
}

export interface Invitation {
  email: string;
  role: Role;
  expiresAt: string;
  acceptUrl: string;
}

/**
 * Invites an email to the caller's company. The server sends no email: the manager
 * passes the link on, and the invitation can only be accepted by someone signed
 * in with that same email (Better Auth checks it on accept).
 */
export async function inviteMember(ctx: Ctx, email: string, role: Role): Promise<Invitation> {
  const normalized = email.toLowerCase();
  if (await memberByEmail(ctx, normalized)) throw new MemberProblem(`${normalized} is already a member of your company.`);
  const db = await adapter();
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 3600 * 1000);
  // One open invitation per email: replace an older pending one.
  await db.deleteMany({
    model: "invitation",
    where: [
      { field: "organizationId", value: ctx.orgId },
      { field: "email", value: normalized },
      { field: "status", value: "pending" },
    ],
  });
  const invitation = await db.create<Record<string, unknown>, { id: string }>({
    model: "invitation",
    data: { organizationId: ctx.orgId, email: normalized, role: storedRole(role), status: "pending", expiresAt, createdAt: new Date(), inviterId: ctx.userId },
  });
  return { email: normalized, role, expiresAt: expiresAt.toISOString(), acceptUrl: `${BASE_URL}/accept-invitation?id=${encodeURIComponent(invitation.id)}` };
}

/**
 * Removes a member from the caller's company. Their membership row goes, so the
 * per-request check in tenant.ts refuses their very next call; their refresh
 * tokens and saved consent for this company go too, so they can't quietly get
 * a new token for it (book lesson 18.14).
 */
export async function removeMember(ctx: Ctx, email: string): Promise<{ email: string }> {
  const target = await memberByEmail(ctx, email);
  // The same message whether the person doesn't exist or belongs to another company.
  if (!target) throw new MemberProblem(`No member with the email ${email.toLowerCase()} in your company.`);
  // The caller is a manager and can't remove themselves, so a company always keeps
  // at least one manager: no separate "last manager" check is needed.
  if (target.userId === ctx.userId) throw new MemberProblem("You can't remove yourself. Ask another manager to do it.");

  const db = await adapter();

  await db.delete({ model: "member", where: [{ field: "id", value: target.id }] });
  const ofThisCompany = [
    { field: "userId", value: target.userId },
    { field: "referenceId", value: ctx.orgId },
  ];
  await db.updateMany({ model: "oauthRefreshToken", where: ofThisCompany, update: { revoked: new Date() } });
  await db.deleteMany({ model: "oauthConsent", where: ofThisCompany });
  return { email: target.email };
}
