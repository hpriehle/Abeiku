// The inbox's people view: who is staying or booked, who needs a person, where the bot is quiet.
// GET the whole view; POST { conversationId, quiet } silences the bot in one chat or lets it answer.

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/admin/auth";
import { getHotelById } from "@/lib/db";
import { inboxPeople, setBotQuiet } from "@/lib/guest-requests/chats";

async function view(hotelId: string) {
  const hotel = await getHotelById(hotelId);
  if (!hotel) return NextResponse.json({ error: "Hotel not found" }, { status: 404 });
  return NextResponse.json(await inboxPeople(hotel));
}

const failed = (err: unknown) => {
  console.error("[chat-bot]", (err as Error)?.message ?? err);
  return NextResponse.json({ error: "Something went wrong on our side. Please try again in a moment." }, { status: 500 });
};

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return await view(session.hotelId);
  } catch (err) {
    return failed(err);
  }
}

export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { conversationId, quiet } = ((await request.json().catch(() => null)) ?? {}) as { conversationId?: unknown; quiet?: unknown };
  if (typeof conversationId !== "string" || typeof quiet !== "boolean") {
    return NextResponse.json({ error: "Missing conversationId or quiet" }, { status: 400 });
  }
  try {
    if (!(await setBotQuiet(session.hotelId, conversationId, quiet))) return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    return await view(session.hotelId);
  } catch (err) {
    return failed(err);
  }
}
