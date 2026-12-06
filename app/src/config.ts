import { z } from 'zod';

const Env = z.object({
  DATABASE_URL: z.string().url(),
  PORT: z.coerce.number().int().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  FIELD_KEY: z.string().min(40, 'FIELD_KEY: 32 bytes em base64'),
  COOKIE_SECURE: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
});
export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const c = Env.parse(env);
  if (c.NODE_ENV === 'production' && !c.COOKIE_SECURE) throw new Error('COOKIE_SECURE must be true in production');
  return c;
}

export const SECURITY = {
  sessionIdleMs: 30 * 60_000,
  sessionAbsoluteMs: 12 * 60 * 60_000,
  reauthWindowMs: 10 * 60_000,
  maxFailedLogins: 5,
  lockoutMs: 15 * 60_000,
} as const;
