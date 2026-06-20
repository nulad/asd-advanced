import Database from "better-sqlite3";
import { createSchema } from "./schema.js";
import type { DatabaseConnection, DatabaseRunResult, SqlParams } from "./types.js";
import { seedLeads } from "../leads/repository.js";

export class SqliteDatabaseConnection implements DatabaseConnection {
  constructor(private readonly db: Database.Database) {
    this.db.pragma("foreign_keys = ON");
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async run(sql: string, params?: SqlParams): Promise<DatabaseRunResult> {
    const result = this.db.prepare(sql).run(params ?? []);
    return { changes: result.changes };
  }

  async get<T>(sql: string, params?: SqlParams): Promise<T | undefined> {
    return this.db.prepare(sql).get(params ?? []) as T | undefined;
  }

  async all<T>(sql: string, params?: SqlParams): Promise<T[]> {
    return this.db.prepare(sql).all(params ?? []) as T[];
  }

  async transaction<T>(work: (tx: DatabaseConnection) => Promise<T>): Promise<T> {
    await this.exec("BEGIN");
    try {
      const result = await work(this);
      await this.exec("COMMIT");
      return result;
    } catch (error) {
      await this.exec("ROLLBACK");
      throw error;
    }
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

export async function createSeededInMemoryDatabase(): Promise<DatabaseConnection> {
  const db = await createInMemoryDatabase();
  await seedLeads(db);
  return db;
}
