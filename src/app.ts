import express, { type NextFunction, type Request, type Response } from "express";
import type { DatabaseConnection } from "./db/types.js";
import { createSession, getSessionById, UnknownLeadError } from "./sessions/repository.js";

export function createApp(db: DatabaseConnection) {
  const app = express();

  app.use(express.json());

  app.post("/sessions", asyncHandler(async (request, response) => {
    const parsed = parseCreateSessionBody(request.body);
    const session = await createSession(db, parsed);
    response.status(201).json(session);
  }));

  app.get("/sessions/:id", asyncHandler(async (request, response) => {
    const sessionId = request.params.id;
    if (typeof sessionId !== "string") {
      response.status(400).json({ error: "Session id is required" });
      return;
    }

    const session = await getSessionById(db, sessionId);

    if (!session) {
      response.status(404).json({ error: "Session not found" });
      return;
    }

    response.json(session);
  }));

  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    if (error instanceof BadRequestError) {
      response.status(400).json({ error: error.message });
      return;
    }

    if (error instanceof UnknownLeadError) {
      response.status(400).json({ error: error.message, leadId: error.leadId });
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
