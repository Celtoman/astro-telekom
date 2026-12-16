import { HttpException } from '@nestjs/common';

export interface ThrottleReply {
  header?(name: string, value: string): unknown;
}

export function retrySeconds(response: Response): number | null {
  const value = response.headers?.get('retry-after')?.trim();
  if (!value) return null;
  const seconds = /^\d+$/.test(value) ? Number(value)
    : value.endsWith(' GMT') ? Math.ceil((Date.parse(value) - Date.now()) / 1000) : NaN;
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

export function addressLimit(reply: ThrottleReply | undefined, seconds: number | null): never {
  if (seconds !== null) reply?.header?.('Retry-After', String(seconds));
  throw new HttpException('Повторите запрос чуть позже', 429);
}

export class AddressThrottle extends HttpException {
  constructor(readonly seconds: number | null) {
    super('Подсказки адреса временно недоступны', 503);
  }
}

export async function withThrottle<T>(request: Promise<T>, reply?: ThrottleReply): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof AddressThrottle) addressLimit(reply, error.seconds);
    throw error;
  }
}
