import { randomUUID } from "node:crypto";

import type { AwilixContainer } from "awilix";
import { asFunction, asValue, createContainer, InjectionMode } from "awilix";
import { getTableName, sql } from "drizzle-orm";
import { pino } from "pino";
import pinoPretty from "pino-pretty";
import { afterAll, beforeAll, inject } from "vite-plus/test";

import { getAuth } from "@/server/auth";
import type { Cradle } from "@/server/cradle";
import { getDatabase } from "@/server/database/database";
import { schema } from "@/server/database/schema";
import { EmailAdapter } from "@/server/services/EmailAdapter";
import { serviceRegistrations } from "@/server/services/registrations";
import { S3StorageAdapter } from "@/server/services/S3StorageAdapter";
import {
  s3Options as createS3Options,
  dropDatabase,
  recreateDatabase,
  withDatabase,
} from "@/server/testContainers";

export function useTestDependencies() {
  let databaseName: string | undefined;
  let database: ReturnType<typeof getDatabase> | undefined;
  let container: AwilixContainer<Cradle>;
  const s3Options = createS3Options(inject("s3Url"));
  const emailConnectionUrl = "smtp://localhost:1025";
  const systemEmailFrom = "test@localhost";

  beforeAll(async () => {
    const logger = pino({ level: "debug" }, pinoPretty());

    databaseName = `${inject("templateDatabase")}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    await recreateDatabase(
      inject("postgresAdminUrl"),
      databaseName,
      inject("templateDatabase"),
    );

    database = getDatabase({ logger }, databaseUrl(databaseName));
    container = createContainer<Cradle>({
      injectionMode: InjectionMode.PROXY,
      strict: true,
    });

    // Test-only auth secret, not a real credential.
    // bearer:disable javascript_lang_hardcoded_secret
    container.register({
      ...serviceRegistrations,
      logger: asValue(logger),
      database: asValue(database),
      storage: asFunction(
        (deps: Cradle) => new S3StorageAdapter(deps, s3Options),
      ).singleton(),
      email: asFunction(
        () =>
          new EmailAdapter({
            connectionUrl: emailConnectionUrl,
          }),
      ).singleton(),
      auth: asFunction((deps: Cradle) =>
        getAuth(deps, {
          authSecret: "test-auth-secret",
          origin: "https://test.local",
          rateLimit: false,
          systemEmailFrom,
        }),
      ).singleton(),
    });
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    try {
      await database?.$client.end();
    } finally {
      if (databaseName !== undefined) {
        await dropDatabase(inject("postgresAdminUrl"), databaseName);
      }
    }
  });

  function getContainer() {
    return container;
  }

  async function nukeAppState() {
    const database = getContainer().resolve("database");
    const tables = Object.values(schema).map((table) => getTableName(table));

    for (const table of tables) {
      await database.execute(sql.raw(`TRUNCATE TABLE "${table}" CASCADE;`));
    }
  }

  return { getContainer, nukeAppState };
}

function databaseUrl(databaseName: string): string {
  return withDatabase(inject("postgresAdminUrl"), databaseName);
}

const SETUP_TIMEOUT_MS = 60_000;
