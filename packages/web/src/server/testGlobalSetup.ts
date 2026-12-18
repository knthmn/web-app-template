import type { TestProject } from "vite-plus/test/node";

import {
  pushSchema,
  startTestPostgres,
  startTestS3,
  testDatabaseBaseName,
} from "@/server/testContainers";

export default async function setup(project: TestProject) {
  const postgres = await startTestPostgres(testDatabaseBaseName());

  let s3;
  try {
    await pushSchema(postgres.databaseUrl);
    s3 = await startTestS3();
  } catch (error) {
    await postgres.stop().catch(() => undefined);
    throw error;
  }

  project.provide("postgresAdminUrl", postgres.adminUrl);
  project.provide("templateDatabase", postgres.databaseName);
  project.provide("s3Url", s3.endpoint);

  return async () => {
    await Promise.allSettled([postgres.stop(), s3.stop()]);
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    postgresAdminUrl: string;
    templateDatabase: string;
    s3Url: string;
  }
}
