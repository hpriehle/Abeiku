"use client";

import { apiRequest } from "@/lib/admin/api-client";
import type { ChatPeople, InboxPeople } from "@/lib/guest-requests/chats";
import { ErrorNotice, useAdminAction } from "../../useAdminAction";

/** Under the thread header: why the guest needs a person, an alert that failed, and whether the bot answers here. */
export function PeopleBar({
  conversationId,
  info,
  botAnswers,
  onChange,
}: {
  conversationId: string;
  info: ChatPeople | undefined;
  /** The bot is on for this guest (quiet or not). */
  botAnswers: boolean;
  onChange: (people: InboxPeople) => void;
}) {
  const { busy, error, setError, run } = useAdminAction();
  const quietUntil = info?.quietUntil ?? null;
  if (!botAnswers && !info?.needsPerson) return null;

  const setQuiet = async (quiet: boolean) => {
    const r = await run("quiet", () =>
      apiRequest<InboxPeople>("/api/admin/chat-bot", {
        method: "POST",
        json: { conversationId, quiet },
        fallbackError: "We couldn't change the bot. Please try again.",
      })
    );
    if (r?.ok) onChange(r.data);
  };

  return (
    <div className="px-4 py-2 border-b border-gray-100 space-y-2 text-xs">
      {info?.needsPerson && (
        <p className="text-red-800 break-words">
          <span className="font-semibold">Needs a person</span>
          {info.reason && !info.alertFailed && <> · {info.reason}</>}
        </p>
      )}
      {info?.alertFailed && (
        <p className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-red-800 break-words">
          The WhatsApp alert to the manager was not delivered: {info.alertFailed}
        </p>
      )}
      {botAnswers && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-gray-700">
            {quietUntil ? (
              <>
                <span className="font-semibold">Bot is quiet</span> until{" "}
                {new Date(quietUntil).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}
              </>
            ) : (
              "The bot answers in this chat"
            )}
          </p>
          <button type="button" disabled={busy} onClick={() => setQuiet(!quietUntil)} className="admin-btn-secondary">
            {quietUntil ? "Let the bot answer" : "Silence the bot"}
          </button>
        </div>
      )}
      <ErrorNotice message={error} onDismiss={() => setError(null)} />
    </div>
  );
}
