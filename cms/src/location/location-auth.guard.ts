import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import {
  CMS_DEMO_SESSION_COOKIE,
  CMS_DEMO_SESSION_PREFIX,
} from '../auth/auth.constants';
import { TrackingCredentialService } from './tracking-credential.service';
import type { LocationAuthContext } from './tracking-credential.types';

/**
 * Accepts either CMS OTP Bearer session or opaque device tracking token (trk.*).
 */
@Injectable()
export class LocationAuthGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly tracking: TrackingCredentialService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      cmsSession?: unknown;
      locationAuth?: LocationAuthContext;
    }>();

    const header = req.headers['authorization'] ?? req.headers['Authorization'];
    const bearerToken =
      typeof header === 'string' && /^Bearer\s+/i.test(header)
        ? header.replace(/^Bearer\s+/i, '').trim()
        : undefined;

    const cookieHeader = req.headers.cookie;
    const cookieString = Array.isArray(cookieHeader)
      ? cookieHeader.join(';')
      : cookieHeader;
    const demoCookieToken = cookieString
      ?.split(';')
      .map((entry) => entry.trim())
      .find((entry) => entry.startsWith(`${CMS_DEMO_SESSION_COOKIE}=`))
      ?.slice(CMS_DEMO_SESSION_COOKIE.length + 1);
    const token =
      bearerToken ||
      (demoCookieToken?.startsWith(`${CMS_DEMO_SESSION_PREFIX}.`)
        ? demoCookieToken
        : undefined);

    if (!token) throw new UnauthorizedException('Missing credentials');

    if (TrackingCredentialService.isTrackingToken(token)) {
      req.locationAuth = await this.tracking.resolveTrackingToken(token);
      return true;
    }

    const session = await this.auth.resolveSession(token);
    req.cmsSession = session;
    req.locationAuth = {
      kind: 'otp',
      vehicleId: session.operator.vehicleId,
      autoNumber: session.operator.autoNumber,
      screenId: session.screen?.id || null,
      operatorId: session.operator.id,
      deviceId: null,
    };
    return true;
  }
}
