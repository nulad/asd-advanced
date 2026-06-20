export type SqlParams = unknown[] | Record<string, unknown>;

export interface DatabaseRunResult {
  changes: number;
}

export interface DatabaseConnection {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: SqlParams): Promise<DatabaseRunResult>;
  get<T>(sql: string, params?: SqlParams): Promise<T | undefined>;
  all<T>(sql: string, params?: SqlParams): Promise<T[]>;
  transaction<T>(work: (tx: DatabaseConnection) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
