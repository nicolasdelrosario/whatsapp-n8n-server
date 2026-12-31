import path from "node:path";
import { config } from "dotenv";
import { expand } from "dotenv-expand";
import { z } from "zod";

expand(
  config({
    path: path.resolve(
      process.cwd(),
      process.env.NODE_ENV === "test" ? ".env.test" : ".env",
    ),
    quiet: true,
  }),
);

const optionalString = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);

const ZodEnvSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
    PORT: z.coerce.number().int().positive().default(3000),
    API_KEY: z.string().min(1),
    BROADCAST_DELAY_MS: z.coerce.number().int().nonnegative().default(1500),
    RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(60),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    POSTGRES_URL: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().url().optional(),
    ),
    WEBHOOK_URL: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.url({ protocol: /^https?$/ }).optional(),
    ),
    WEBHOOK_SECRET: optionalString,
    MEDIA_DIR: z.string().default("./data/media"),
    MEDIA_MAX_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(25 * 1024 * 1024),
  })
  .refine((value) => !value.WEBHOOK_URL || value.WEBHOOK_SECRET, {
    message: "WEBHOOK_SECRET is required when WEBHOOK_URL is set",
    path: ["WEBHOOK_SECRET"],
  });

const parsedEnv = ZodEnvSchema.safeParse(process.env);

if (!parsedEnv.success) {
  console.error("Invalid env:");
  console.error(JSON.stringify(parsedEnv.error.flatten().fieldErrors, null, 2));

  process.exit(1);
}

const env = parsedEnv.data;

export { env };
