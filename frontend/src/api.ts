import type { Lead, Session } from "./types";

// Same-origin API: in production the Node backend serves the static build,
// and in dev Vite proxies these paths to the backend (see vite.config.ts).

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    headers: { "content-type": "application/json" },
    ...init
  });

  if (!response.ok) {
    let message = `Request to ${url} failed (${response.status})`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body?.error) {
        message = body.error;
      }
    } catch {
      // non-JSON error body; keep the default message
    }
    throw new Error(message);
  }

  return (await response.json()) as T;
}

export function getLeads(): Promise<Lead[]> {
  return request<Lead[]>("/leads");
}

export function createSession(agentId: string, leadIds: string[]): Promise<Session> {
  return request<Session>("/sessions", {
    method: "POST",
    body: JSON.stringify({ agentId, leadIds })
  });
}

export function startSession(sessionId: string): Promise<Session> {
  return request<Session>(`/sessions/${sessionId}/start`, { method: "POST" });
}

export function getSession(sessionId: string): Promise<Session> {
  return request<Session>(`/sessions/${sessionId}`);
}
