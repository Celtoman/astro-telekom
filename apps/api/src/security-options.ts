import { HttpException, ValidationPipe } from '@nestjs/common';
import { normalizeIP, type RateLimitPluginOptions } from '@fastify/rate-limit';
import type IORedis from 'ioredis';

function positiveInteger(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function rateLimitWindow() {
  return positiveInteger(process.env.RATE_LIMIT_WINDOW_MS, 60_000);
}

export function rateLimitBucketForPath(url: string) {
  // Fastify accepts absolute-form request targets and keeps that form in request.url.
  // Extract the raw path, without URL's dot-segment/percent normalization, so the
  // limiter classifies the same path as the router and shares counters across hosts.
  const absolute = /^https?:\/\/[^/?#]+(\/[^?#]*)?(?:\?[^#]*)?$/i.exec(url);
  const path = absolute ? absolute[1] || '/' : url.split('?')[0];
  if (path === '/api/v1/auth/login') return 'login';
  if (path === '/api/v1/address-suggestions') return 'address-suggestions';
  if (path === '/api/v1/address-checks') return 'address-checks';
  if (path === '/api/v1/leads') return 'leads';
  if (path.startsWith('/api/v1/lead-access/')) return 'lead-access';
  return 'default';
}

export function rateLimitForPath(url: string) {
  const bucket = rateLimitBucketForPath(url);
  if (bucket === 'login') return positiveInteger(process.env.RATE_LIMIT_LOGIN_MAX, 5);
  if (bucket === 'address-suggestions') return positiveInteger(process.env.RATE_LIMIT_SUGGESTIONS_MAX, 60);
  if (bucket === 'leads' || bucket === 'address-checks' || bucket === 'lead-access') {
    return positiveInteger(process.env.RATE_LIMIT_PUBLIC_WRITE_MAX, 10);
  }
  return positiveInteger(process.env.RATE_LIMIT_DEFAULT_MAX, 300);
}

export function rateLimitKeyForRequest(url: string, ip: string) {
  return `${normalizeIP(ip)}:${rateLimitBucketForPath(url)}`;
}

export function createRateLimitOptions(redis?: IORedis): RateLimitPluginOptions {
  return {
    global: true,
    redis,
    max: (request) => rateLimitForPath(request.url),
    keyGenerator: (request) => rateLimitKeyForRequest(request.url, request.ip),
    timeWindow: rateLimitWindow(),
    skipOnError: false,
    enableDraftSpec: true,
    // Nest's exception filter does not recognize the plugin's default plain Error.
    errorResponseBuilder: (_request, { statusCode }) => new HttpException('Превышен лимит запросов', statusCode),
  };
}

export function createGlobalValidationPipe() {
  return new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    validationError: { target: false, value: false },
  });
}
