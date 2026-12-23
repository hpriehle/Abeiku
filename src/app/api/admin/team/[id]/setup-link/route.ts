import { NextResponse } from "next/server";
import { getSession } from "@/lib/admin/auth";
import { canManageTeam } from "@/lib/admin/roles";
import { getManager } from "@/lib/db/team";
import { newSetupLink } from "../../links";

// A new one-time link for a manager of this hotel. Sends nothing: the admin copies it. Their
// current password keeps working until they use the link; using it ends their sessions.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canManageTeam(session.role)) return NextResponse.json({ error: "Only the hotel's admin can manage the team." }, { status: 403 });

  const { id } = await params;
  try {
    const manager = await getManager(session.hotelId, id);
    if (!manager) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ id: manager.id, name: manager.name, setup_url: await newSetupLink(manager.id) });
  } catch (err) {
    console.error("[team] new link failed:", (err as Error).message);
    return NextResponse.json({ error: "We couldn't make a new link. Please try again." }, { status: 500 });
  }
}
