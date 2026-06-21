import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { getLeads, getSession } from "../api";
import type { Call, Lead, Session } from "../types";

const DEFAULT_POLL_INTERVAL_MS = 1500;
const LINE_COUNT = 2;

interface DialerScreenProps {
  pollIntervalMs?: number;
}

export function DialerScreen({ pollIntervalMs = DEFAULT_POLL_INTERVAL_MS }: DialerScreenProps) {
  const { id } = useParams<{ id: string }>();
  const [session, setSession] = useState<Session | null>(null);
  const [leadsById, setLeadsById] = useState<Map<string, Lead>>(new Map());
  const [error, setError] = useState<string | null>(null);

  // Lead name/phone aren't on the call records, so fetch the leads once and
  // build a lookup to label each line/call card.
  useEffect(() => {
    let active = true;
    getLeads()
      .then((leads) => {
        if (active) {
          setLeadsById(new Map(leads.map((lead) => [lead.id, lead])));
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(messageOf(cause));
        }
      });
    return () => {
      active = false;
    };
  }, []);

  // Backend-driven simulation: we only observe via polling, never drive it.
  // Recursive setTimeout (not setInterval) avoids overlapping requests and lets
  // us stop once the session reaches its terminal STOPPED state.
  useEffect(() => {
    if (!id) {
      return;
    }

    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      try {
        const next = await getSession(id);
        if (!active) {
          return;
        }
        setSession(next);
        setError(null);
        if (next.status === "STOPPED") {
          return;
        }
      } catch (cause) {
        if (!active) {
          return;
        }
        setError(messageOf(cause));
      }

      if (active) {
        timer = setTimeout(poll, pollIntervalMs);
      }
    };

    void poll();

    return () => {
      active = false;
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [id, pollIntervalMs]);

  const ringingCalls = useMemo(
    () => (session ? session.calls.filter((call) => call.status === "RINGING") : []),
    [session]
  );

  function leadLabel(call: Call): { name: string; phone: string } {
    const lead = leadsById.get(call.leadId);
    return { name: lead?.name ?? call.leadId, phone: lead?.phone ?? "" };
  }

  return (
    <main className="screen">
      <header className="screen__header">
        <div className="screen__title-row">
          <h1>Live Dialer</h1>
          {session && (
            <span className={`badge badge--status status--${session.status}`} data-testid="session-status">
              {session.status}
            </span>
          )}
        </div>
        <p className="screen__subtitle">Session {id}</p>
        <Link className="back-link" to="/">
          ← Back to leads
        </Link>
      </header>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      {!session ? (
        <p>Loading session…</p>
      ) : (
        <>
          <section className="panel">
            <h2>Active Lines</h2>
            <div className="lines">
              {Array.from({ length: LINE_COUNT }, (_, index) => {
                const call = ringingCalls[index];
                if (!call) {
                  return (
                    <div className="line line--idle" data-testid={`line-${index}`} key={index}>
                      <span className="line__label">Line {index + 1}</span>
                      <span className="line__idle">Idle</span>
                    </div>
                  );
                }
                const { name, phone } = leadLabel(call);
                return (
                  <div className="line line--active" data-testid={`line-${index}`} key={index}>
                    <span className="line__label">Line {index + 1}</span>
                    <span className="line__name">{name}</span>
                    <span className="line__phone">{phone}</span>
                    <span className="badge badge--ringing">{call.status}</span>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="panel metrics" data-testid="metrics">
            <h2>Metrics</h2>
            <dl className="metrics__grid">
              <Metric testId="metric-attempted" label="Attempted" value={session.attempted} />
              <Metric testId="metric-connected" label="Connected" value={session.connected} />
              <Metric testId="metric-failed" label="Failed" value={session.failed} />
              <Metric testId="metric-canceled" label="Canceled" value={session.canceled} />
            </dl>
          </section>

          <section className="panel">
            <h2>Calls</h2>
            {session.calls.length === 0 ? (
              <p>No calls yet.</p>
            ) : (
              <ul className="call-list">
                {session.calls.map((call) => {
                  const isWinner = call.id === session.winnerCallId;
                  const { name, phone } = leadLabel(call);
                  return (
                    <li
                      key={call.id}
                      data-testid={`call-${call.id}`}
                      className={`call${isWinner ? " call--winner" : ""}`}
                    >
                      <span className="call__name">{name}</span>
                      <span className="call__phone">{phone}</span>
                      <span className={`badge status--${call.status}`}>{call.status}</span>
                      {isWinner && <span className="badge badge--winner">Winner</span>}
                      <span className={`badge ${call.crmSynced ? "badge--synced" : "badge--pending"}`}>
                        {call.crmSynced ? "Synced" : "Not synced"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  );
}

function Metric({ testId, label, value }: { testId: string; label: string; value: number }) {
  return (
    <div className="metric" data-testid={testId}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : "Something went wrong";
}
