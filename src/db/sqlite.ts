import Database from "better-sqlite3";
import { createSchema } from "./schema.js";
import type { DatabaseConnection, SqlParams } from "./types.js";

export class SqliteDatabaseConnection implements DatabaseConnection {
  constructor(private readonly db: Database.Database) {
    this.db.pragma("foreign_keys = ON");
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async get<T>(sql: string, params?: SqlParams): Promise<T | undefined> {
    return this.db.prepare(sql).get(params ?? []) as T | undefined;
  }

  async all<T>(sql: string, params?: SqlParams): Promise<T[]> {
    return this.db.prepare(sql).all(params ?? []) as T[];
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

export async function createInMemoryDatabase(): Promise<DatabaseConnection> {
  const db = new SqliteDatabaseConnection(new Database(":memory:"));
  await createSchema(db);
  return db;
}
