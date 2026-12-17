import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { ADMIN_SESSION_COOKIE, AuthService, AuthUser } from './auth.service';

const TELEGRAM_ONLY = Symbol('telegram-only');
export const TelegramOnly = () => SetMetadata(TELEGRAM_ONLY, true);

const MACHINE_ONLY = Symbol('machine-only');
export const MachineOnly = () => SetMetadata(MACHINE_ONLY, true);

interface AdminRequest {
  headers: { authorization?: string; 'x-admin-token'?: string | string[]; 'x-telegram-key'?: string | string[] };
  cookies?: Record<string, string | undefined>;
  user?: AuthUser;
}

@Injectable()
export class AdminTokenGuard implements CanActivate {
  // A protected write can authenticate before parsing, then reach the Nest guard.
  private readonly authenticatedSessions = new WeakSet<AdminRequest>();

  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (Reflect.getMetadata(TELEGRAM_ONLY, context.getClass()) === true) {
      return this.authenticateTelegram(context.switchToHttp().getRequest<AdminRequest>());
    }
    const machineOnly = Reflect.getMetadata(MACHINE_ONLY, context.getHandler()) === true
      || Reflect.getMetadata(MACHINE_ONLY, context.getClass()) === true;
    return this.authenticate(context.switchToHttp().getRequest<AdminRequest>(), machineOnly);
  }

  authenticateTelegram(request: AdminRequest) {
    const expected = process.env.TELEGRAM_INTERNAL_KEY;
    const supplied = request.headers['x-telegram-key'];
    if (!expected || expected.length < 32 || expected === process.env.ADMIN_API_TOKEN ||
        typeof supplied !== 'string' || Buffer.byteLength(expected) !== Buffer.byteLength(supplied) ||
        !timingSafeEqual(Buffer.from(expected), Buffer.from(supplied))) throw new UnauthorizedException();
    return true;
  }

  async authenticate(request: AdminRequest, machineOnly: boolean): Promise<boolean> {
    const configuredToken = process.env.ADMIN_API_TOKEN;
    if (configuredToken && request.headers['x-admin-token'] === configuredToken) return true;
    if (machineOnly) throw new UnauthorizedException();
    if (this.authenticatedSessions.has(request)) return true;

    const authorization = request.headers.authorization;
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice(7)
      : request.cookies?.[ADMIN_SESSION_COOKIE];
    if (!token) throw new UnauthorizedException();

    const user = await this.auth.getUserByToken(token);
    if (!user) throw new UnauthorizedException();
    request.user = user;
    this.authenticatedSessions.add(request);
    return true;
  }
}
