import { UnauthorizedException } from '@nestjs/common';
import type { SessionPayload } from '../auth/auth.types';
import type { SupabaseService } from '../supabase/supabase.service';
import { TrackingCredentialService } from './tracking-credential.service';

describe('TrackingCredentialService', () => {
  const session: SessionPayload = {
    accessToken: 'otp-token',
    operator: {
      id: 'op-1',
      displayName: 'Op',
      roleCode: 'cms_operator',
      vehicleId: 'veh-1',
      autoNumber: 'KA01AB1234',
    },
    screen: {
      id: 'scr-1',
      code: 'LEFT',
      label: 'Left',
      placement: 'left',
    },
    screens: [],
  };

  function createService() {
    const supabase = { isConfigured: false } as SupabaseService;
    return new TrackingCredentialService(supabase);
  }

  it('mints an opaque trk.* token bound to vehicle and device', async () => {
    const svc = createService();
    const minted = await svc.mint(session, 'device-abc');
    expect(minted.trackingToken.startsWith('trk.')).toBe(true);
    expect(minted.vehicleId).toBe('veh-1');
    expect(minted.autoNumber).toBe('KA01AB1234');
    expect(minted.deviceId).toBe('device-abc');
    expect(Date.parse(minted.expiresAt)).toBeGreaterThan(Date.now());
  });

  it('refuses memory fallback when CMS_TRACKING_REQUIRE_DB is set', async () => {
    const prev = process.env.CMS_TRACKING_REQUIRE_DB;
    process.env.CMS_TRACKING_REQUIRE_DB = 'true';
    try {
      const svc = createService();
      await expect(svc.mint(session, 'device-xyz')).rejects.toThrow(
        /Supabase is not configured|persist failed/i,
      );
    } finally {
      if (prev === undefined) delete process.env.CMS_TRACKING_REQUIRE_DB;
      else process.env.CMS_TRACKING_REQUIRE_DB = prev;
    }
  });

  it('resolves a valid tracking token independently of OTP', async () => {
    const svc = createService();
    const minted = await svc.mint(session, 'device-abc');
    const auth = await svc.resolveTrackingToken(minted.trackingToken);
    expect(auth.kind).toBe('tracking');
    expect(auth.vehicleId).toBe('veh-1');
    expect(auth.deviceId).toBe('device-abc');
  });

  it('rejects revoked tracking tokens', async () => {
    const svc = createService();
    const minted = await svc.mint(session, 'device-abc');
    await svc.revokeToken(minted.trackingToken);
    await expect(svc.resolveTrackingToken(minted.trackingToken)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rotates by revoking prior credentials for the same device', async () => {
    const svc = createService();
    const first = await svc.mint(session, 'device-abc');
    const second = await svc.mint(session, 'device-abc');
    expect(second.trackingToken).not.toBe(first.trackingToken);
    await expect(svc.resolveTrackingToken(first.trackingToken)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    const auth = await svc.resolveTrackingToken(second.trackingToken);
    expect(auth.vehicleId).toBe('veh-1');
  });
});
