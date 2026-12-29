"use server";

import { getSession } from "@/lib/admin/auth";
import { supabase } from "@/lib/supabase/client";

/** True when the signed-in hotel has any room, also a hidden one. Throws when that can't be checked. */
export async function hotelIsSetUp(): Promise<boolean> {
  const session = await getSession();
  if (!session) throw new Error("Not signed in");
  const { data, error } = await supabase.from("hotel_rooms").select("id").eq("hotel_id", session.hotelId).limit(1);
  if (error) throw error;
  return data.length > 0;
}
