import pino from 'pino';

const level = process.env.LOG_LEVEL || 'info';

export const logger = pino({
  level,
  base: { svc: process.env.MC_SERVICE || 'core' },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-api-key"]',
      'headers.authorization',
      'headers["x-api-key"]',
      '*.password',
      '*.secret',
      '*.apiKey',
      '*.token',
      '*.credentials',
    ],
    censor: '[gizli]',
  },
});

export function childLogger(svc: string) {
  return logger.child({ svc });
}
