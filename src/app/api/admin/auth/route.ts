import { NextRequest, NextResponse } from "next/server";
import { getAdminUserByEmail } from "@/lib/db";
import { getAdminUserByUsername } from "@/lib/db/team";
import { sessionResponse } from "@/lib/admin/login";
import { verifyPassword, COOKIE_NAME } from "@/lib/admin/auth";
import {
  getAttemptStore,
  checkLimit,
  recordFailure,
  clearKeys,
  clientIp,
  loginKeys,
  tooManyMessage,
  LOGIN_LIMIT,
} from "@/lib/auth/rate-limit";

// bcrypt hash of a random throwaway password: unknown emails still pay the
// bcrypt cost, so response time doesn't reveal which emails exist.
const DUMMY_HASH = "$2b$10$.7muuid6tI028qOU4sXTXexD/9ufg/ptzRxTC6DjIj41I4vj1EUXm";

export async function POST(request: NextRequest) {
  try {
    const { email, password } = await request.json();

    if (!email || !password) {
      return NextResponse.json({ error: "Email or username, and password required" }, { status: 400 });
    }

    // Rate limit: 10 failed tries per 15 minutes, per IP and per account.
    const store = await getAttemptStore();
    const keys = loginKeys("admin", clientIp(request.headers), String(email));
    const check = await checkLimit(store, keys, LOGIN_LIMIT);
    if (!check.allowed) {
      return NextResponse.json(
        { error: tooManyMessage(check.retryAfterSec) },
        { status: 429, headers: { "Retry-After": String(check.retryAfterSec) } }
      );
    }

    // The one field takes an email or a username (a username never has an "@").
    const login = String(email).trim();
    const user = login.includes("@") ? await getAdminUserByEmail(login) : await getAdminUserByUsername(login);
    const valid = await verifyPassword(String(password), user?.password_hash ?? DUMMY_HASH);
    if (!user || !valid) {
      await recordFailure(store, keys);
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
    }
    await clearKeys(store, [keys[1]]);

    return await sessionResponse(user);
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
}

export async function DELETE() {
  const response = NextResponse.json({ success: true });
  response.cookies.set(COOKIE_NAME, "", { maxAge: 0, path: "/" });
  return response;
}
