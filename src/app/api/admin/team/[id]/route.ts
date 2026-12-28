import { NextResponse } from "next/server";
import { getSession } from "@/lib/admin/auth";
import { canManageTeam } from "@/lib/admin/roles";
import { getManager, removeManager } from "@/lib/db/team";

// Removes a manager of this hotel. Their sessions stop on the next request (the account is gone).
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canManageTeam(session.role)) return NextResponse.json({ error: "Only the hotel's admin can manage the team." }, { status: 403 });

  const { id } = await params;
  try {
    if (!(await getManager(session.hotelId, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
    await removeManager(session.hotelId, id);
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[team] remove failed:", (err as Error).message);
    return NextResponse.json({ error: "We couldn't remove this person. Please try again." }, { status: 500 });
  }
}
