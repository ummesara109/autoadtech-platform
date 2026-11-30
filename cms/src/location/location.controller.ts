import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { IsString, MaxLength } from 'class-validator';
import { AuthGuard } from '../auth/auth.guard';
import type { SessionPayload } from '../auth/auth.types';
import { UpsertLocationDto } from './dto/upsert-location.dto';
import { LocationAuthGuard } from './location-auth.guard';
import { LocationService } from './location.service';
import { TrackingCredentialService } from './tracking-credential.service';
import type { LocationAuthContext } from './tracking-credential.types';

class MintTrackingCredentialDto {
  @IsString()
  @MaxLength(128)
  deviceId!: string;
}

@Controller('location')
export class LocationController {
  constructor(
    private readonly location: LocationService,
    private readonly tracking: TrackingCredentialService,
    private readonly config: ConfigService,
  ) {}

  /**
   * GPS upsert — OTP Bearer or opaque device tracking token (trk.*).
   * Native FGS uses tracking token so CMS logout does not stop uploads.
   */
  @Post()
  @UseGuards(LocationAuthGuard)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  upsert(
    @Req() req: { locationAuth: LocationAuthContext },
    @Body() dto: UpsertLocationDto,
  ) {
    return this.location.upsertFromAuth(req.locationAuth, dto);
  }

  /**
   * Stop GPS reporting. OTP session stop OR tracking-token stop (explicit
   * "Stop Vehicle Tracking"). CMS logout must NOT call this when native
   * tracking should continue.
   */
  @Post('stop')
  @UseGuards(LocationAuthGuard)
  async stop(@Req() req: { locationAuth: LocationAuthContext }) {
    const auth = req.locationAuth;
    if (auth.kind === 'tracking') {
      // Revoke is done by dedicated endpoint; stop marks vehicle inactive.
    }
    return this.location.stopForVehicleAuth({
      vehicleId: auth.vehicleId,
      autoNumber: auth.autoNumber,
      screenId: auth.screenId,
    });
  }

  /** Issue device tracking credential (OTP session required). Called from native only. */
  @Post('tracking-credential')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  mintCredential(
    @Req() req: { cmsSession: SessionPayload },
    @Body() body: MintTrackingCredentialDto,
  ) {
    return this.tracking.mint(req.cmsSession, body.deviceId);
  }

  /** Revoke tracking credential (tracking token or OTP session with deviceId). */
  @Post('tracking-credential/revoke')
  @UseGuards(LocationAuthGuard)
  async revokeCredential(
    @Req() req: { locationAuth: LocationAuthContext; headers: Record<string, string | string[] | undefined> },
    @Body() body: { deviceId?: string },
  ) {
    const header = req.headers['authorization'] ?? req.headers['Authorization'];
    const bearer =
      typeof header === 'string' && /^Bearer\s+/i.test(header)
        ? header.replace(/^Bearer\s+/i, '').trim()
        : '';

    if (TrackingCredentialService.isTrackingToken(bearer)) {
      await this.tracking.revokeToken(bearer);
      await this.location.stopForVehicleAuth({
        vehicleId: req.locationAuth.vehicleId,
        autoNumber: req.locationAuth.autoNumber,
        screenId: req.locationAuth.screenId,
      });
      return { revoked: true, trackingActive: false };
    }

    const deviceId = String(body?.deviceId || req.locationAuth.deviceId || '').trim();
    if (!deviceId) {
      return { revoked: false, error: 'deviceId required for OTP revoke' };
    }
    await this.tracking.revokeForDevice(req.locationAuth.vehicleId, deviceId);
    await this.location.stopForVehicleAuth({
      vehicleId: req.locationAuth.vehicleId,
      autoNumber: req.locationAuth.autoNumber,
      screenId: req.locationAuth.screenId,
    });
    return { revoked: true, trackingActive: false };
  }

  @Get('mine')
  @UseGuards(AuthGuard)
  mine(@Req() req: { cmsSession: SessionPayload }) {
    return this.location.getMine(req.cmsSession);
  }

  @Get('fleet')
  fleet(
    @Headers('x-cms-internal-key') internalKey?: string,
    @Headers('authorization') authorization?: string,
  ) {
    this.assertFleetAccess(internalKey, authorization);
    return this.location.listFleet();
  }

  private assertFleetAccess(internalKey?: string, authorization?: string) {
    const vercelEnv = this.config.get<string>('VERCEL_ENV');
    const isProduction =
      vercelEnv === 'production' ||
      (this.config.get<string>('NODE_ENV') === 'production' &&
        vercelEnv !== 'preview');
    const dev =
      !isProduction &&
      (this.config.get<string>('CMS_DEV_AUTH')?.trim().toLowerCase() ===
        'true' ||
        !this.config.get<string>('SUPABASE_URL') ||
        String(this.config.get<string>('SUPABASE_URL')).includes(
          'YOUR_PROJECT',
        ));
    if (dev) return;

    const expected = this.config.get<string>('CMS_INTERNAL_KEY')?.trim();
    if (!expected) {
      throw new ForbiddenException('Fleet endpoint requires CMS_INTERNAL_KEY');
    }
    const bearer = authorization?.replace(/^Bearer\s+/i, '').trim();
    if (internalKey === expected || bearer === expected) return;
    throw new ForbiddenException('Invalid internal key');
  }
}
