// Settings > Team: the people of one hotel (table admin_users) and the username login.
// Needs docs/go-live-manager-login.sql (admin_users.username, email nullable).

import { supabase } from "@/lib/supabase/client";
import { isMissingSchemaError } from "@/lib/auth/account";
import { MANAGER_ROLE } from "@/lib/admin/roles";

/** password_hash of someone who hasn't used their setup link yet: no password matches it. */
export const NO_PASSWORD = "!";

export interface TeamUser {
  id: string;
  hotel_id: string;
  email: string | null;
  username: string | null;
  password_hash: string;
  name: string;
  role: string;
  created_at: string;
}

/** Null too when the username column isn't there yet (nobody can have one). */
export async function getAdminUserByUsername(username: string): Promise<TeamUser | null> {
  const { data, error } = await supabase
    .from("admin_users")
    .select("*")
    .eq("username", username.trim().toLowerCase())
    .maybeSingle();
  if (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
  return data;
}

export async function listTeam(hotelId: string): Promise<TeamUser[]> {
  const { data, error } = await supabase
    .from("admin_users")
    .select("id, hotel_id, email, username, password_hash, name, role, created_at")
    .eq("hotel_id", hotelId)
    .order("created_at");
  if (error) throw error;
  return data ?? [];
}

/** The manager with this id in this hotel; null for another hotel's, or for an admin. */
export async function getManager(hotelId: string, id: string): Promise<TeamUser | null> {
  const { data, error } = await supabase
    .from("admin_users")
    .select("*")
    .eq("id", id)
    .eq("hotel_id", hotelId)
    .eq("role", MANAGER_ROLE)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** "taken": the username or the email already signs someone in (any hotel). */
export async function createManager(user: {
  hotel_id: string;
  name: string;
  username: string;
  email: string | null;
}): Promise<TeamUser | "taken"> {
  const { data, error } = await supabase
    .from("admin_users")
    .insert({ ...user, role: MANAGER_ROLE, password_hash: NO_PASSWORD })
    .select()
    .single();
  if (error) {
    if ((error as { code?: string }).code === "23505") return "taken";
    throw error;
  }
  return data;
}

/** Deleting the row ends their sessions (the session check finds no account) and their links. */
export async function removeManager(hotelId: string, id: string): Promise<void> {
  const { error } = await supabase
    .from("admin_users")
    .delete()
    .eq("id", id)
    .eq("hotel_id", hotelId)
    .eq("role", MANAGER_ROLE);
  if (error) throw error;
}

/** Closes every link of this person that is still open, so only the newest one works. */
export async function closeOpenLinks(adminUserId: string): Promise<void> {
  const { error } = await supabase
    .from("password_resets")
    .update({ used_at: new Date().toISOString() })
    .eq("admin_user_id", adminUserId)
    .is("used_at", null);
  if (error) throw error;
}
