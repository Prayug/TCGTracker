import winston from 'winston';
import { env } from '../config/env';
import { redactLogEntry } from '../security/redact';

const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.splat(),
  winston.format.json()
);

const consoleFormat = winston.format.combine(
  winston.format.colorize(),
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.printf(({ timestamp, level, message, ...meta }) => {
    let msg = `${timestamp} [${level}]: ${message}`;
    if (Object.keys(meta).length > 0) {
      msg += ` ${JSON.stringify(meta)}`;
    }
    return msg;
  })
);

const transports: winston.transport[] = [
  new winston.transports.Console({
    format: consoleFormat,
  }),
];

// Add file transport in production
if (env.isProduction) {
  transports.push(
    new winston.transports.File({
      filename: env.log.file,
      format: logFormat,
      maxsize: 5242880, // 5MB
      maxFiles: 5,
    }),
    new winston.transports.File({
      filename: 'error.log',
      level: 'error',
      format: logFormat,
      maxsize: 5242880,
      maxFiles: 5,
    })
  );
}

// Runs before every transport: tokens, links, emails and photo paths never reach a log.
const redact = winston.format((info) => redactLogEntry(info));

export const logger = winston.createLogger({
  level: env.log.level,
  format: winston.format.combine(redact(), logFormat),
  transports,
  exitOnError: false,
});

// Request logger middleware
export const requestLogger = (req: any, res: any, next: any) => {
  const start = Date.now();

  res.on('finish', () => {
    const duration = Date.now() - start;
    logger.info('HTTP Request', {
      method: req.method,
      // The full path: inside a router req.url has lost its mount point, and
      // redaction recognises share links by their full path.
      url: req.originalUrl ?? req.url,
      status: res.statusCode,
      duration: `${duration}ms`,
      ip: req.ip,
    });
  });

  next();
};

export default logger;
