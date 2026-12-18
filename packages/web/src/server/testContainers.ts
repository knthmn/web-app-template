import { execFile } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { Pool } from "pg";
import {
  GenericContainer,
  type StartedTestContainer,
  Wait,
} from "testcontainers";

const POSTGRES_IMAGE = "postgres:18";
const S3_MOCK_IMAGE = "adobe/s3mock:5.2.2";
const S3_MOCK_PORT = 9090;
const S3_BUCKET_NAME = "default-bucket";
const MAILPIT_IMAGE = "axllent/mailpit:v1.31";
const MAILPIT_WEB_PORT = 8025;
const MAILPIT_SMTP_PORT = 1025;
const DATABASE_USER = "postgres";
// Password of a throwaway test container, not a real credential.
// bearer:disable javascript_lang_hardcoded_secret
const DATABASE_PASSWORD = "postgres";
const CONTAINER_STARTUP_TIMEOUT_MS = 180_000;
const SCHEMA_PUSH_TIMEOUT_MS = 180_000;

const ADMIN_DATABASE = "postgres";
const DEFAULT_DATABASE = "test";
const DATABASE_BASE_NAME = /^[a-z0-9_]{1,40}$/;
const RESERVED_DATABASES = [ADMIN_DATABASE, "template0", "template1"];
// A base name must not equal the derived name of another base.
const DERIVED_DATABASE_SUFFIX = /_(e2e|[0-9a-f]{16})$/;

export interface TestPostgres {
  adminUrl: string;
  databaseName: string;
  databaseUrl: string;
  stop: () => Promise<void>;
}

export interface TestMailpit {
  smtp: string;
  web: string;
  stop: () => Promise<void>;
}

export interface TestS3 {
  endpoint: string;
  stop: () => Promise<void>;
}

export function testDatabaseBaseName(): string {
  const url = process.env["TEST_DATABASE_URL"];
  if (url === undefined || url === "") return DEFAULT_DATABASE;
  const name =
    decodeURIComponent(
      parseTestUrl("TEST_DATABASE_URL", url).pathname.slice(1),
    ) || DEFAULT_DATABASE;
  if (
    !DATABASE_BASE_NAME.test(name) ||
    DERIVED_DATABASE_SUFFIX.test(name) ||
    RESERVED_DATABASES.includes(name)
  ) {
    throw new Error(
      `The database name in TEST_DATABASE_URL must match ${String(DATABASE_BASE_NAME)}, not end in _e2e or _<16 hex digits>, and not be ${RESERVED_DATABASES.join(", ")}: ${name}`,
    );
  }
  return name;
}

export async function startTestPostgres(
  databaseName: string,
): Promise<TestPostgres> {
  const serverUrl = process.env["TEST_DATABASE_URL"];
  if (serverUrl === undefined || serverUrl === "") {
    const container = await startPostgres(databaseName);
    const databaseUrl = container.getConnectionUri();
    return {
      adminUrl: withDatabase(databaseUrl, ADMIN_DATABASE),
      databaseName,
      databaseUrl,
      stop: async () => {
        await container.stop();
      },
    };
  }

  const adminUrl = withDatabase(serverUrl, ADMIN_DATABASE);
  await recreateDatabase(adminUrl, databaseName);
  return {
    adminUrl,
    databaseName,
    databaseUrl: withDatabase(serverUrl, databaseName),
    stop: () => dropDatabase(adminUrl, databaseName),
  };
}

export async function startTestMailpit(): Promise<TestMailpit> {
  const webUrl = process.env["TEST_MAILPIT_URL"];
  if (webUrl === undefined || webUrl === "") {
    const container = await startMailpit();
    return {
      ...mailpitUrls(container),
      stop: async () => {
        await container.stop();
      },
    };
  }

  const web = parseTestUrl("TEST_MAILPIT_URL", webUrl);
  return {
    smtp: `smtp://${web.hostname}:${String(MAILPIT_SMTP_PORT)}`,
    web: web.origin,
    stop: () => Promise.resolve(),
  };
}

export async function startTestS3(): Promise<TestS3> {
  const url = process.env["TEST_S3_URL"];
  if (url === undefined || url === "") {
    const container = await startS3Mock();
    return {
      endpoint: s3Endpoint(container),
      stop: async () => {
        await container.stop();
      },
    };
  }

  return {
    endpoint: parseTestUrl("TEST_S3_URL", url).origin,
    stop: () => Promise.resolve(),
  };
}

/** Parses a URL from an environment variable without echoing its value, which can hold a password. */
function parseTestUrl(variable: string, value: string): URL {
  try {
    return new URL(value);
  } catch {
    throw new Error(`${variable} is not a valid URL`);
  }
}

export function withDatabase(url: string, databaseName: string): string {
  const result = parseTestUrl("TEST_DATABASE_URL", url);
  result.pathname = `/${encodeURIComponent(databaseName)}`;
  return result.toString();
}

export async function recreateDatabase(
  adminUrl: string,
  databaseName: string,
  template?: string,
): Promise<void> {
  await withAdminConnection(adminUrl, async (admin) => {
    await admin.query(
      `DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)} WITH (FORCE)`,
    );
    await admin.query(
      `CREATE DATABASE ${quoteIdentifier(databaseName)}${
        template === undefined ? "" : ` TEMPLATE ${quoteIdentifier(template)}`
      }`,
    );
  });
}

export async function dropDatabase(
  adminUrl: string,
  databaseName: string,
): Promise<void> {
  await withAdminConnection(adminUrl, async (admin) => {
    await admin.query(
      `DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)} WITH (FORCE)`,
    );
  });
}

async function withAdminConnection(
  adminUrl: string,
  run: (admin: Pool) => Promise<void>,
): Promise<void> {
  const admin = new Pool({ connectionString: adminUrl });
  try {
    await run(admin);
  } finally {
    await admin.end();
  }
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function startPostgres(database: string) {
  return new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase(database)
    .withUsername(DATABASE_USER)
    .withPassword(DATABASE_PASSWORD)
    .withWaitStrategy(
      Wait.forAll([
        Wait.forListeningPorts(),
        Wait.forLogMessage("is ready to accept connections"),
      ]),
    )
    .withStartupTimeout(CONTAINER_STARTUP_TIMEOUT_MS)
    .start();
}

function startS3Mock() {
  return new GenericContainer(S3_MOCK_IMAGE)
    .withExposedPorts(S3_MOCK_PORT)
    .withEnvironment({
      COM_ADOBE_TESTING_S3MOCK_STORE_INITIAL_BUCKETS: S3_BUCKET_NAME,
    })
    .withWaitStrategy(
      Wait.forAll([
        Wait.forListeningPorts(),
        Wait.forHttp("/favicon.ico", S3_MOCK_PORT),
      ]),
    )
    .withStartupTimeout(CONTAINER_STARTUP_TIMEOUT_MS)
    .start();
}

function startMailpit() {
  return new GenericContainer(MAILPIT_IMAGE)
    .withExposedPorts(MAILPIT_WEB_PORT, MAILPIT_SMTP_PORT)
    .withEnvironment({
      MP_MAX_MESSAGES: "5000",
      MP_SMTP_AUTH_ACCEPT_ANY: "1",
      MP_SMTP_AUTH_ALLOW_INSECURE: "1",
    })
    .withWaitStrategy(Wait.forListeningPorts())
    .withStartupTimeout(CONTAINER_STARTUP_TIMEOUT_MS)
    .start();
}

function mailpitUrls(container: StartedTestContainer) {
  const host = container.getHost();
  return {
    smtp: `smtp://${host}:${String(container.getMappedPort(MAILPIT_SMTP_PORT))}`,
    web: `http://${host}:${String(container.getMappedPort(MAILPIT_WEB_PORT))}`,
  };
}

function s3Endpoint(container: StartedTestContainer) {
  return `http://${container.getHost()}:${String(container.getMappedPort(S3_MOCK_PORT))}`;
}

export function s3Options(endpoint: string) {
  return {
    credentials: {
      accessKeyId: "arbitrary-key",
      secretAccessKey: "arbitrary-secret",
    },
    endpoint,
    region: "us-east-1",
    bucketName: S3_BUCKET_NAME,
    forcePathStyle: true,
  };
}

export async function pushSchema(connectionUri: string): Promise<void> {
  const packageDir = fileURLToPath(new URL("../..", import.meta.url));
  await new Promise<void>((resolve, reject) => {
    execFile(
      `${packageDir}node_modules/.bin/drizzle-kit`,
      ["push"],
      {
        cwd: packageDir,
        env: { ...process.env, DATABASE_URL: connectionUri },
        timeout: SCHEMA_PUSH_TIMEOUT_MS,
      },
      (error, _stdout, stderr) => {
        if (error) {
          reject(
            new Error(`Failed to push database schema\n${stderr}`, {
              cause: error,
            }),
          );
          return;
        }
        resolve();
      },
    );
  });
}
