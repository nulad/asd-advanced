export type SqlParams = unknown[] | Record<string, unknown>;

export interface DatabaseConnection {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: SqlParams): Promise<void>;
  get<T>(sql: string, params?: SqlParams): Promise<T | undefined>;
  all<T>(sql: string, params?: SqlParams): Promise<T[]>;
  close(): Promise<void>;
}
