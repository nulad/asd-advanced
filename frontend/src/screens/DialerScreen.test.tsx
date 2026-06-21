import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Call, Lead, Session } from "../types";
import { DialerScreen } from "./DialerScreen";

vi.mock("../api", () => ({
  getLeads: vi.fn(),
  getSession: vi.fn()
}));

import { getLeads, getSession } from "../api";

const getLeadsMock = vi.mocked(getLeads);
const getSessionMock = vi.mocked(getSession);

const leads: Lead[] = [
  {
    id: "lead-001",
    name: "Dr. Amelia Tan",
    company: "Tanjong Pagar Family Clinic",
    phone: "+65 6221 4300",
    email: "amelia.tan@tpfamily.sg",
    crmExternalId: "crm-contact-001"
  },
  {
    id: "lead-002",
    name: "Dr. Marcus Lim",
    company: "Orchard Health Partners",
    phone: "+65 6734 1188",
    email: "marcus.lim@orchardhealth.sg",
    crmExternalId: "crm-contact-002"
  }
];

function makeCall(overrides: Partial<Call> & Pick<Call, "id" | "leadId" | "status">): Call {
  return {
    sessionId: "session-1",
    startedAt: "2026-06-21T09:00:00.000Z",
    endedAt: null,
    providerCallId: `mock-call-${overrides.id}`,
    crmSynced: false,
    ...overrides
  };
}

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: "session-1",
    agentId: "agent-001",
    winnerCallId: null,
    status: "RUNNING",
    attempted: 0,
    connected: 0,
    failed: 0,
    canceled: 0,
    queue: [],
    calls: [],
    ...overrides
  };
}

const runningSession = makeSession({
  status: "RUNNING",
  attempted: 2,
  calls: [
    makeCall({ id: "call-1", leadId: "lead-001", status: "RINGING" }),
    makeCall({ id: "call-2", leadId: "lead-002", status: "RINGING" })
  ]
});

const winnerSession = makeSession({
  status: "STOPPED",
  winnerCallId: "call-1",
  attempted: 2,
  connected: 1,
  canceled: 1,
  calls: [
    makeCall({
      id: "call-1",
      leadId: "lead-001",
      status: "CONNECTED",
      endedAt: "2026-06-21T09:00:05.000Z",
      crmSynced: true
    }),
    makeCall({
      id: "call-2",
      leadId: "lead-002",
      status: "CANCELED_BY_DIALER",
      endedAt: "2026-06-21T09:00:05.000Z",
      crmSynced: true
    })
  ]
});

function renderScreen(props: { pollIntervalMs?: number } = {}) {
  return render(
    <MemoryRouter initialEntries={["/sessions/session-1"]}>
      <Routes>
        <Route path="/sessions/:id" element={<DialerScreen {...props} />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  getLeadsMock.mockResolvedValue(leads);
  getSessionMock.mockResolvedValue(runningSession);
});

describe("DialerScreen", () => {
  it("renders two active line cards with lead name, phone, and status", async () => {
    renderScreen();

    const line0 = await screen.findByTestId("line-0");
    expect(within(line0).getByText("Dr. Amelia Tan")).toBeInTheDocument();
    expect(within(line0).getByText("+65 6221 4300")).toBeInTheDocument();
    expect(within(line0).getByText("RINGING")).toBeInTheDocument();

    const line1 = screen.getByTestId("line-1");
    expect(within(line1).getByText("Dr. Marcus Lim")).toBeInTheDocument();
    expect(within(line1).getByText("+65 6734 1188")).toBeInTheDocument();
    expect(within(line1).getByText("RINGING")).toBeInTheDocument();
  });

  it("renders the session metrics panel", async () => {
    getSessionMock.mockResolvedValue(winnerSession);
    renderScreen();

    const metrics = await screen.findByTestId("metrics");
    expect(within(within(metrics).getByTestId("metric-attempted")).getByText("2")).toBeInTheDocument();
    expect(within(within(metrics).getByTestId("metric-connected")).getByText("1")).toBeInTheDocument();
    expect(within(within(metrics).getByTestId("metric-failed")).getByText("0")).toBeInTheDocument();
    expect(within(within(metrics).getByTestId("metric-canceled")).getByText("1")).toBeInTheDocument();
  });

  it("highlights the winner call when winnerCallId is set", async () => {
    getSessionMock.mockResolvedValue(winnerSession);
    renderScreen();

    const winnerCard = await screen.findByTestId("call-call-1");
    expect(winnerCard).toHaveClass("call--winner");
    expect(within(winnerCard).getByText(/winner/i)).toBeInTheDocument();

    const otherCard = screen.getByTestId("call-call-2");
    expect(otherCard).not.toHaveClass("call--winner");
  });

  it("shows per-call CRM sync status read from crm_synced", async () => {
    const session = makeSession({
      status: "RUNNING",
      attempted: 2,
      failed: 1,
      calls: [
        makeCall({
          id: "call-1",
          leadId: "lead-001",
          status: "NO_ANSWER",
          endedAt: "2026-06-21T09:00:05.000Z",
          crmSynced: true
        }),
        makeCall({ id: "call-2", leadId: "lead-002", status: "RINGING", crmSynced: false })
      ]
    });
    getSessionMock.mockResolvedValue(session);
    renderScreen();

    const syncedCall = await screen.findByTestId("call-call-1");
    expect(within(syncedCall).getByText("Synced")).toBeInTheDocument();

    const pendingCall = screen.getByTestId("call-call-2");
    expect(within(pendingCall).getByText("Not synced")).toBeInTheDocument();
  });

  it("polls GET /sessions/:id and reflects updated state", async () => {
    getSessionMock.mockResolvedValueOnce(runningSession).mockResolvedValue(winnerSession);
    renderScreen({ pollIntervalMs: 10 });

    const line0 = await screen.findByTestId("line-0");
    expect(within(line0).getByText("RINGING")).toBeInTheDocument();

    // Next poll returns the stopped/winner state.
    expect(await screen.findByText(/winner/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("session-status")).toHaveTextContent("STOPPED"));
    expect(getSessionMock.mock.calls.length).toBeGreaterThan(1);
  });

  it("surfaces an error when polling fails", async () => {
    getSessionMock.mockRejectedValue(new Error("session unreachable"));
    renderScreen();

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/session unreachable/)).toBeInTheDocument();
  });
});
