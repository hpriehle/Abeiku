"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/admin/api-client";
import { copyText } from "@/components/partner/copy";

type Person = { id: string; name: string; username: string | null; email: string | null; role: string; pending: boolean };
type Issued = { name: string; setup_url: string };

export function TeamManager() {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState("");
  const [issued, setIssued] = useState<Issued | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");

  const load = useCallback(async () => {
    const res = await apiRequest<{ people: Person[] }>("/api/admin/team");
    if (res.ok) setPeople(res.data.people);
    else setError(res.error);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load of the list
    load();
  }, [load]);

  // "New link" and "Remove" sit at the bottom of the page, the link and any error at the top:
  // bring them on screen (does nothing when they already are).
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (issued || error) feedback.current?.scrollIntoView({ block: "nearest" });
  }, [issued, error]);

  // One request at a time; shows the link (or the error) and refreshes the list.
  async function run(url: string, init: Parameters<typeof apiRequest>[1]) {
    if (busy) return false;
    setBusy(true);
    setError("");
    const res = await apiRequest<Partial<Issued>>(url, init);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return false;
    }
    if (res.data.setup_url) {
      setIssued(res.data as Issued);
      setCopied(false);
    }
    await load();
    return true;
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (await run("/api/admin/team", { method: "POST", json: { name, username, email } })) {
      setName("");
      setUsername("");
      setEmail("");
    }
  }

  return (
    <div className="space-y-6">
      <div ref={feedback} className="space-y-6 scroll-mt-4">
      {error && <p className="admin-error" role="alert">{error}</p>}

      {issued && (
        <div className="admin-card" role="status">
          <h2 className="admin-h2">Setup link for {issued.name}</h2>
          <p className="admin-hint mb-3">
            Copy this link and send it to them yourself (WhatsApp is fine). Nothing is emailed or texted. It works once, for 7 days. They choose a password and land in the inbox.
          </p>
          <input readOnly value={issued.setup_url} aria-label="Setup link" onFocus={(e) => e.target.select()} className="admin-input" />
          <button type="button" className="admin-btn-primary mt-3 w-full sm:w-auto" onClick={async () => setCopied(await copyText(issued.setup_url))}>
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
      )}
      </div>

      <form onSubmit={add} className="admin-card space-y-4">
        <h2 className="admin-h2">Add a person</h2>
        <div>
          <label htmlFor="team-name" className="admin-label">Name</label>
          <input id="team-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} className="admin-input" />
        </div>
        <div>
          <label htmlFor="team-username" className="admin-label">Username</label>
          <input
            id="team-username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="dan"
            className="admin-input"
          />
          <p className="admin-hint">What they type to sign in.</p>
        </div>
        <div>
          <label htmlFor="team-email" className="admin-label">Email (optional)</label>
          <input id="team-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="admin-input" />
          <p className="admin-hint">Not needed. We never send them anything.</p>
        </div>
        <button type="submit" disabled={busy} className="admin-btn-primary w-full sm:w-auto">
          {busy ? "Working..." : "Add and get the link"}
        </button>
      </form>

      <div className="admin-card">
        <h2 className="admin-h2 mb-2">People</h2>
        {!people ? (
          <p className="text-sm text-gray-600">{error ? "Couldn't load." : "Loading..."}</p>
        ) : (
          <ul className="divide-y divide-gray-200">
            {people.map((p) => (
              <li key={p.id} className="py-3 flex flex-col sm:flex-row sm:items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-gray-900 truncate">{p.name}</p>
                  <p className="text-xs text-gray-600 truncate">
                    {p.username || p.email} · {p.role === "manager" ? (p.pending ? "Manager, hasn't set a password yet" : "Manager") : "Admin"}
                  </p>
                </div>
                {p.role === "manager" && (
                  <div className="flex gap-2">
                    <button type="button" disabled={busy} className="admin-btn-secondary" onClick={() => run(`/api/admin/team/${p.id}/setup-link`, { method: "POST" })}>
                      New link
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      className="admin-btn-danger"
                      onClick={() => {
                        if (window.confirm(`Remove ${p.name}? They are signed out and can't sign in again.`)) run(`/api/admin/team/${p.id}`, { method: "DELETE" });
                      }}
                    >
                      Remove
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
