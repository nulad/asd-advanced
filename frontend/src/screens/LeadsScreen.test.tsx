import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Lead, Session } from "../types";
import { LeadsScreen } from "./LeadsScreen";

vi.mock("../api", () => ({
  getLeads: vi.fn(),
  createSession: vi.fn(),
  startSession: vi.fn()
}));

import { createSession, getLeads, startSession } from "../api";

const getLeadsMock = vi.mocked(getLeads);
const createSessionMock = vi.mocked(createSession);
const startSessionMock = vi.mocked(startSession);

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
  },
  {
    id: "lead-003",
    name: "Dr. Priya Nair",
    company: "Serangoon Community Medical",
    phone: "+65 6288 2044",
    email: "priya.nair@serangoonmedical.sg",
    crmExternalId: "crm-contact-003"
  }
];

function createdSession(overrides: Partial<Session> = {}): Session {
  return {
    id: "session-1",
    agentId: "agent-001",
    winnerCallId: null,
    status: "CREATED",
    attempted: 0,
    connected: 0,
    failed: 0,
    canceled: 0,
    queue: [],
    calls: [],
    ...overrides
  };
}

function renderScreen() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<LeadsScreen />} />
        <Route path="/sessions/:id" element={<div>Live Dialer View</div>} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  getLeadsMock.mockResolvedValue(leads);
  createSessionMock.mockResolvedValue(createdSession());
  startSessionMock.mockResolvedValue(createdSession({ status: "RUNNING" }));
});

describe("LeadsScreen", () => {
  it("loads and displays the seeded leads with checkboxes", async () => {
    renderScreen();

    expect(await screen.findByLabelText(/Dr\. Amelia Tan/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Dr\. Marcus Lim/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Dr\. Priya Nair/)).toBeInTheDocument();
    expect(getLeadsMock).toHaveBeenCalledTimes(1);

    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(leads.length);
    checkboxes.forEach((checkbox) => expect(checkbox).not.toBeChecked());
  });

  it("keeps the create button disabled until at least one lead is selected", async () => {
    const user = userEvent.setup();
    renderScreen();

    const createButton = await screen.findByRole("button", { name: /create dialer session/i });
    expect(createButton).toBeDisabled();

    await user.click(screen.getByLabelText(/Dr\. Amelia Tan/));
    expect(createButton).toBeEnabled();

    await user.click(screen.getByLabelText(/Dr\. Amelia Tan/));
    expect(createButton).toBeDisabled();
  });

  it("keeps the start button disabled until a session has been created", async () => {
    renderScreen();

    const startButton = await screen.findByRole("button", { name: /^start$/i });
    expect(startButton).toBeDisabled();
  });

  it("creates a CREATED session from the selected leads in dial order", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByLabelText(/Dr\. Priya Nair/));
    await user.click(screen.getByLabelText(/Dr\. Amelia Tan/));

    await user.click(screen.getByRole("button", { name: /create dialer session/i }));

    await waitFor(() => expect(createSessionMock).toHaveBeenCalledTimes(1));
    // Dial order follows the order leads are listed, not click order.
    expect(createSessionMock).toHaveBeenCalledWith("agent-001", ["lead-001", "lead-003"]);

    const status = await screen.findByTestId("session-status");
    expect(status).toHaveTextContent("CREATED");
    expect(startSessionMock).not.toHaveBeenCalled();
  });

  it("enables start only after a session is created", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByLabelText(/Dr\. Amelia Tan/));
    await user.click(screen.getByRole("button", { name: /create dialer session/i }));

    const startButton = await screen.findByRole("button", { name: /^start$/i });
    await waitFor(() => expect(startButton).toBeEnabled());
  });

  it("starts the created session and navigates to the live dialer view", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByLabelText(/Dr\. Amelia Tan/));
    await user.click(screen.getByRole("button", { name: /create dialer session/i }));

    const startButton = await screen.findByRole("button", { name: /^start$/i });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);

    await waitFor(() => expect(startSessionMock).toHaveBeenCalledWith("session-1"));
    expect(await screen.findByText("Live Dialer View")).toBeInTheDocument();
  });

  it("surfaces an error when loading leads fails", async () => {
    getLeadsMock.mockRejectedValue(new Error("network down"));
    renderScreen();

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/network down/)).toBeInTheDocument();
  });
});
