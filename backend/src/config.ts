import { z } from 'zod';

export const MESSAGE_LIFETIME = 300_000;
export const SESSION_LIFETIME = 8 * 60 * 60 * 1000;
export const COOKIE_NAME = 'nexus.sid';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(5000),
  MONGO_URI: z.string().regex(/^mongodb(?:\+srv)?:\/\//),
  APP_ORIGIN: z.url().refine(value => {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && url.origin === value;
  }),
  SESSION_SECRET: z.string().min(43).max(256).refine(value => {
    const isHex = /^[a-fA-F0-9]{64,}$/.test(value) && value.length % 2 === 0;
    const isBase64 = /^[A-Za-z0-9+/_-]+={0,2}$/.test(value);
    return new Set(value).size >= 10 && (isHex || (isBase64 && Buffer.from(value, 'base64').length >= 32));
  }),
  REGISTRATION_CODE: z.string().max(128).optional(),
  STATIC_DIR: z.string().optional(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(1).default(0),
});

export type Config = z.output<typeof schema>;

export function parseConfig(env: NodeJS.ProcessEnv): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new Error('Invalid configuration: ' + result.error.issues.map(issue => issue.path.join('.')).join(', '));
  }
  const config = result.data;
  if (config.NODE_ENV === 'production' &&
    (!config.APP_ORIGIN.startsWith('https://') || (config.REGISTRATION_CODE?.length ?? 0) < 16)) {
    throw new Error('Hosted beta requires an HTTPS APP_ORIGIN and a registration code of at least 16 characters');
  }
  if (config.NODE_ENV !== 'production' && config.NODE_ENV !== 'test' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(new URL(config.APP_ORIGIN).hostname)) {
    throw new Error('Development APP_ORIGIN must use a loopback hostname');
  }
  return config;
}
