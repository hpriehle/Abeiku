import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/admin/auth";
import { canManageTeam, usernameProblem } from "@/lib/admin/roles";
import { normaliseEmail } from "@/lib/auth/account";
import { createManager, listTeam, NO_PASSWORD } from "@/lib/db/team";
import { newSetupLink } from "./links";

const FORBIDDEN = { error: "Only the hotel's admin can manage the team." };

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canManageTeam(session.role)) return NextResponse.json(FORBIDDEN, { status: 403 });
  try {
    const people = (await listTeam(session.hotelId)).map((u) => ({
      id: u.id,
      name: u.name,
      username: u.username,
      email: u.email,
      role: u.role,
      pending: u.password_hash === NO_PASSWORD,
    }));
    return NextResponse.json({ people });
  } catch (err) {
    console.error("[team] list failed:", (err as Error).message);
    return NextResponse.json({ error: "We couldn't load the team. Please try again." }, { status: 500 });
  }
}

// Adds a manager and answers with a one-time setup link. Sends no email or text: the admin
// copies the link into a message (same as a partner's setup link).
export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canManageTeam(session.role)) return NextResponse.json(FORBIDDEN, { status: 403 });

  const body = await request.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
  if (!name || name.length > 80) return NextResponse.json({ error: "Please enter their name." }, { status: 400 });
  const problem = usernameProblem(username);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  // Email is optional and never needed.
  const email = body?.email ? normaliseEmail(body.email) : null;
  if (body?.email && !email) return NextResponse.json({ error: "That email doesn't look right. You can leave it empty." }, { status: 400 });

  try {
    const user = await createManager({ hotel_id: session.hotelId, name, username, email });
    if (user === "taken") {
      return NextResponse.json({ error: "That username or email is already in use. Pick another one." }, { status: 409 });
    }
    return NextResponse.json({ id: user.id, name: user.name, setup_url: await newSetupLink(user.id) });
  } catch (err) {
    console.error("[team] add failed:", (err as Error).message);
    return NextResponse.json({ error: "We couldn't add this person. Please try again." }, { status: 500 });
  }
}
