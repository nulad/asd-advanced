import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { createSession, getLeads, startSession } from "../api";
import type { Lead, Session } from "../types";

const DEFAULT_AGENT_ID = "agent-001";

export function LeadsScreen() {
  const navigate = useNavigate();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [agentId, setAgentId] = useState(DEFAULT_AGENT_ID);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    getLeads()
      .then((fetched) => {
        if (active) {
          setLeads(fetched);
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(messageOf(cause));
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  // Dial order follows the order leads are listed, filtered to the selection.
  const selectedLeadIds = useMemo(
    () => leads.filter((lead) => selected.has(lead.id)).map((lead) => lead.id),
    [leads, selected]
  );

  function toggleLead(leadId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(leadId)) {
        next.delete(leadId);
      } else {
        next.add(leadId);
      }
      return next;
    });
  }

  async function handleCreate() {
    setError(null);
    setCreating(true);
    try {
      const created = await createSession(agentId.trim(), selectedLeadIds);
      setSession(created);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setCreating(false);
    }
  }

  async function handleStart() {
    if (!session) {
      return;
    }
    setError(null);
    setStarting(true);
    try {
      await startSession(session.id);
      navigate(`/sessions/${session.id}`);
    } catch (cause) {
      setError(messageOf(cause));
      setStarting(false);
    }
  }

  const canCreate =
    !creating && session === null && selectedLeadIds.length > 0 && agentId.trim() !== "";
  const canStart = !starting && session !== null && session.status === "CREATED";

  return (
    <main className="screen">
      <header className="screen__header">
        <h1>Multi-Line Dialer</h1>
        <p className="screen__subtitle">
          Select clinic leads, create a dialer session, then start the 2-line power dialer.
        </p>
      </header>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      <section className="panel">
        <label className="agent-field">
          <span>Agent ID</span>
          <input
            type="text"
            value={agentId}
            disabled={session !== null}
            onChange={(event) => setAgentId(event.target.value)}
          />
        </label>
      </section>

      <section className="panel">
        <h2>Leads</h2>
        {loading ? (
          <p>Loading leads…</p>
        ) : leads.length === 0 ? (
          <p>No leads available.</p>
        ) : (
          <ul className="lead-list">
            {leads.map((lead) => (
              <li key={lead.id} className="lead">
                <label className="lead__label">
                  <input
                    type="checkbox"
                    checked={selected.has(lead.id)}
                    disabled={session !== null}
                    onChange={() => toggleLead(lead.id)}
                  />
                  <span className="lead__name">{lead.name}</span>
                  <span className="lead__company">{lead.company}</span>
                  <span className="lead__phone">{lead.phone}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel actions">
        <button type="button" onClick={handleCreate} disabled={!canCreate}>
          {creating ? "Creating…" : "Create Dialer Session"}
        </button>
        <button type="button" onClick={handleStart} disabled={!canStart}>
          {starting ? "Starting…" : "Start"}
        </button>
      </section>

      {session && (
        <section className="panel session-summary">
          <h2>Session</h2>
          <dl>
            <div>
              <dt>ID</dt>
              <dd data-testid="session-id">{session.id}</dd>
            </div>
            <div>
              <dt>Status</dt>
              <dd data-testid="session-status">{session.status}</dd>
            </div>
            <div>
              <dt>Queued leads</dt>
              <dd>{selectedLeadIds.length}</dd>
            </div>
          </dl>
        </section>
      )}
    </main>
  );
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : "Something went wrong";
}
