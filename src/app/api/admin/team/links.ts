import { createResetToken, getResetStore, SETUP_TOKEN_TTL_MS } from "@/lib/auth/password-reset";
import { resetLink } from "@/lib/auth/password-reset-emails";
import { closeOpenLinks } from "@/lib/db/team";

/** A fresh one-time setup link (7 days). Any earlier link of this person stops working. */
export async function newSetupLink(adminUserId: string): Promise<string> {
  await closeOpenLinks(adminUserId);
  const token = await createResetToken(await getResetStore(), adminUserId, Date.now(), SETUP_TOKEN_TTL_MS);
  return `${resetLink(token)}&setup=1`;
}
