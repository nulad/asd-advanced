import { join } from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import {
  DialerService,
  type DialerServiceOptions,
  SessionAlreadyStoppedError,
  SessionNotFoundError
} from "./dialer/service.js";
import {
  getLeadCrmActivities,
  getMockCrmActivities,
  getMockCrmContacts
} from "./crm/repository.js";
import type { DatabaseConnection } from "./db/types.js";
import { getAllLeads } from "./leads/repository.js";
import { createSession, getSessionById, UnknownLeadError } from "./sessions/repository.js";

export interface AppOptions {
  dialer?: DialerServiceOptions;
  /**
   * Absolute path to the built React bundle (`frontend/dist`). When set, the
   * backend serves it on the same origin as the API, with an SPA fallback to
   * `index.html` for unmatched GET navigations.
   */
  staticDir?: string;
}

export function createApp(db: DatabaseConnection, options: AppOptions = {}) {
  const app = express();
  const dialer = new DialerService(db, options.dialer);

  app.use(express.json());

  app.get("/health", (_request, response) => {
    response.json({ status: "ok" });
  });

  app.get("/leads", asyncHandler(async (_request, response) => {
    response.json(await getAllLeads(db));
  }));

  app.post("/sessions", asyncHandler(async (request, response) => {
    const parsed = parseCreateSessionBody(request.body);
    const session = await createSession(db, parsed);
    response.status(201).json(session);
  }));

  app.post("/sessions/:id/start", asyncHandler(async (request, response) => {
    const sessionId = parseSessionId(request.params.id);
    const session = await dialer.startSession(sessionId);
    response.json(session);
  }));

  app.get("/sessions/:id", asyncHandler(async (request, response) => {
    const sessionId = parseSessionId(request.params.id);

    const session = await getSessionById(db, sessionId);

    if (!session) {
      response.status(404).json({ error: "Session not found" });
      return;
    }

    response.json(session);
  }));

  app.get("/mock-crm/contacts", asyncHandler(async (_request, response) => {
    response.json(await getMockCrmContacts(db));
  }));

  app.get("/mock-crm/activities", asyncHandler(async (_request, response) => {
    response.json(await getMockCrmActivities(db));
  }));

  app.get("/leads/:id/crm-activities", asyncHandler(async (request, response) => {
    const leadId = parseRequiredParam(request.params.id, "Lead id is required");
    response.json(await getLeadCrmActivities(db, leadId));
  }));

  if (options.staticDir) {
    const staticDir = options.staticDir;
    app.use(express.static(staticDir));

    // SPA fallback: any unmatched GET (a client-side route, refresh, or deep
    // link) returns the app shell. API routes are registered earlier, so they
    // always win and keep returning JSON.
    app.use((request: Request, response: Response, next: NextFunction) => {
      if (request.method !== "GET") {
        next();
        return;
      }
      response.sendFile(join(staticDir, "index.html"));
    });
  }

  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    if (error instanceof BadRequestError) {
      response.status(400).json({ error: error.message });
      return;
    }

    if (error instanceof UnknownLeadError) {
      response.status(400).json({ error: error.message, leadId: error.leadId });
      return;
    }

    if (error instanceof SessionNotFoundError) {
      response.status(404).json({ error: "Session not found" });
      return;
    }

    if (error instanceof SessionAlreadyStoppedError) {
      response.status(409).json({ error: error.message, sessionId: error.sessionId });
      return;
    }

    console.error(error);
    response.status(500).json({ error: "Internal server error" });
  });

  return app;
}

function asyncHandler(
  handler: (request: Request, response: Response, next: NextFunction) => Promise<void>
) {
  return (request: Request, response: Response, next: NextFunction) => {
    void handler(request, response, next).catch(next);
  };
}

function parseSessionId(value: unknown): string {
  return parseRequiredParam(value, "Session id is required");
}

function parseRequiredParam(value: unknown, message: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new BadRequestError(message);
  }

  return value;
}

function parseCreateSessionBody(body: unknown): { agentId: string; leadIds: string[] } {
  if (!isRecord(body)) {
    throw new BadRequestError("Request body must be a JSON object");
  }

  const agentId = body.agentId;
  const leadIds = body.leadIds;

  if (typeof agentId !== "string" || agentId.trim() === "") {
    throw new BadRequestError("agentId is required");
  }

  if (!Array.isArray(leadIds) || leadIds.length === 0) {
    throw new BadRequestError("leadIds must be a non-empty array");
  }

  if (!leadIds.every((leadId) => typeof leadId === "string" && leadId.trim() !== "")) {
    throw new BadRequestError("leadIds must contain only non-empty strings");
  }

  if (new Set(leadIds).size !== leadIds.length) {
    throw new BadRequestError("leadIds must be unique");
  }

  return {
    agentId,
    leadIds
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

class BadRequestError extends Error {}
