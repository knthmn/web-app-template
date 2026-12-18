import type { TestProject } from "vite-plus/test/node";

import {
  pushSchema,
  s3Endpoint,
  startPostgres,
  startS3Mock,
} from "@/server/testContainers";

export default async function setup(project: TestProject) {
  const postgresContainer = await startPostgres(TEMPLATE_DATABASE);

  let s3Container;
  try {
    await pushSchema(postgresContainer.getConnectionUri());
    s3Container = await startS3Mock();
  } catch (error) {
    await postgresContainer.stop().catch(() => undefined);
    throw error;
  }

  const postgresUrl = new URL(postgresContainer.getConnectionUri());
  postgresUrl.pathname = `/${ADMIN_DATABASE}`;

  project.provide("postgresUrl", postgresUrl.toString());
  project.provide("s3Url", s3Endpoint(s3Container));

  return async () => {
    await Promise.allSettled([postgresContainer.stop(), s3Container.stop()]);
  };
}

export const TEMPLATE_DATABASE = "test_template";
export const ADMIN_DATABASE = "postgres";

declare module "vitest" {
  export interface ProvidedContext {
    postgresUrl: string;
    s3Url: string;
  }
}
