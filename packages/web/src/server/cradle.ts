import type { Logger } from "pino";

import { EmailAdapter } from "@/server/services/EmailAdapter";
import { S3StorageAdapter } from "@/server/services/S3StorageAdapter";

import type { Auth } from "./auth";
import type { Drizzle } from "./database/database";

export type Cradle = {
  logger: Logger;
  database: Drizzle;
  storage: S3StorageAdapter;
  email: EmailAdapter;
  auth: Auth;
};
