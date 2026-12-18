import { EventEmitter } from "node:events";

import { Pool } from "pg";
import type { Logger } from "pino";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  getDatabase,
  hasPostgresErrorCode,
  violatedConstraint,
} from "@/server/database/database";

const UNIQUE_VIOLATION = "23505";

function postgresError(code: string, constraint?: string) {
  return Object.assign(new Error("database error"), { code, constraint });
}

describe("hasPostgresErrorCode", () => {
  it("finds the code on the error", () => {
    expect(
      hasPostgresErrorCode(postgresError(UNIQUE_VIOLATION), UNIQUE_VIOLATION),
    ).toBe(true);
  });

  it("finds the code on a nested cause", () => {
    const error = new Error("service failed", {
      cause: new Error("query failed", {
        cause: postgresError(UNIQUE_VIOLATION),
      }),
    });
    expect(hasPostgresErrorCode(error, UNIQUE_VIOLATION)).toBe(true);
  });

  it("stops on a cyclic cause chain", () => {
    const error = new Error("cyclic");
    error.cause = error;
    expect(hasPostgresErrorCode(error, UNIQUE_VIOLATION)).toBe(false);
  });

  it("returns false for another code or a non-error", () => {
    expect(hasPostgresErrorCode(postgresError("23503"), UNIQUE_VIOLATION)).toBe(
      false,
    );
    expect(hasPostgresErrorCode("23505", UNIQUE_VIOLATION)).toBe(false);
  });
});

describe("violatedConstraint", () => {
  it("returns the constraint of the matching cause", () => {
    const error = new Error("service failed", {
      cause: new Error("query failed", {
        cause: postgresError(UNIQUE_VIOLATION, "user_email_unique"),
      }),
    });
    expect(violatedConstraint(error, UNIQUE_VIOLATION)).toBe(
      "user_email_unique",
    );
  });

  it("returns undefined when the code does not match or has no constraint", () => {
    expect(
      violatedConstraint(postgresError("23503", "fk"), UNIQUE_VIOLATION),
    ).toBeUndefined();
    expect(
      violatedConstraint(postgresError(UNIQUE_VIOLATION), UNIQUE_VIOLATION),
    ).toBeUndefined();
  });
});

describe("getDatabase", () => {
  it("logs an error on a pool connection", async () => {
    const warn = vi.fn();
    const logger = { warn, trace: vi.fn() } as unknown as Logger;
    const pool = new Pool();
    const database = getDatabase({ logger }, pool);
    const connection = new EventEmitter();
    const error = new Error("connection terminated");

    database.$client.emit("connect", connection);
    connection.emit("error", error);

    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      { err: error },
      "A database connection failed",
    );
    await pool.end();
  });

  it("logs an idle connection failure once and does not crash", async () => {
    const warn = vi.fn();
    const logger = { warn, trace: vi.fn() } as unknown as Logger;
    const pool = new Pool();
    const database = getDatabase({ logger }, pool);
    const connection = new EventEmitter();
    const error = new Error("idle client failed");

    database.$client.emit("connect", connection);
    connection.emit("error", error);
    expect(() => database.$client.emit("error", error)).not.toThrow();

    expect(warn).toHaveBeenCalledOnce();
    await pool.end();
  });
});
