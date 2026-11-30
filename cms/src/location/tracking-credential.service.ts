import {
  Injectable,
  Logger,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { SupabaseService } from '../supabase/supabase.service';
import type { SessionPayload } from '../auth/auth.types';
import type {
  LocationAuthContext,
  TrackingCredentialRecord,
} from './tracking-credential.types';

const TOKEN_PREFIX = 'trk.';
const DEFAULT_TTL_DAYS = 180;

@Injectable()
export class TrackingCredentialService {
  private readonly logger = new Logger(TrackingCredentialService.name);
  /** Local fallback when Supabase table is missing. */
  private readonly memory = new Map<string, TrackingCredentialRecord>();

  constructor(private readonly supabase: SupabaseService) {}

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private ttlDays(): number {
    const n = Number(process.env.CMS_TRACKING_TOKEN_TTL_DAYS || DEFAULT_TTL_DAYS);
    return Number.isFinite(n) && n > 0 ? Math.min(n, 730) : DEFAULT_TTL_DAYS;
  }

  /**
   * Production / Vercel must persist credentials in Supabase.
   * In-memory fallback is local-dev only (no multi-instance durability).
   */
  private allowMemoryFallback(): boolean {
    const vercelEnv = process.env.VERCEL_ENV;
    if (vercelEnv === 'production' || vercelEnv === 'preview') return false;
    if (process.env.NODE_ENV === 'production' && vercelEnv !== 'development') {
      return false;
    }
    if (process.env.CMS_TRACKING_REQUIRE_DB === 'true') return false;
    return true;
  }

  private failPersist(message: string): never {
    throw new BadRequestException(
      `Tracking credential persist failed: ${message}. Apply cms/supabase/migrations/202611260001_cms_device_tracking_credentials.sql`,
    );
  }

  /**
   * Mint opaque tracking token after OTP + consent.
   * Plain token returned once — never log it.
   */
  async mint(
    session: SessionPayload,
    deviceId: string,
  ): Promise<{
    trackingToken: string;
    expiresAt: string;
    vehicleId: string;
    autoNumber: string;
    deviceId: string;
  }> {
    const did = String(deviceId || '').trim().slice(0, 128);
    if (!did) throw new BadRequestException('deviceId is required');

    const vehicleId = session.operator.vehicleId;
    const autoNumber = session.operator.autoNumber;
    if (!vehicleId || !autoNumber) {
      throw new BadRequestException('Session has no vehicle association');
    }

    const raw = TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const tokenHash = this.hash(raw);
    const now = new Date();
    const expiresAt = new Date(
      now.getTime() + this.ttlDays() * 864e5,
    ).toISOString();
    const id = randomUUID();

    const row: TrackingCredentialRecord = {
      id,
      vehicleId,
      autoNumber,
      deviceId: did,
      tokenHash,
      tokenPrefix: raw.slice(0, 12),
      expiresAt,
      revokedAt: null,
      createdAt: now.toISOString(),
      lastUsedAt: null,
      createdByOperatorId: session.operator.id || null,
    };

    // Revoke prior active credentials for same vehicle+device
    await this.revokeForDevice(vehicleId, did);

    if (this.supabase.isConfigured) {
      try {
        const { error } = await this.supabase.client
          .from('cms_device_tracking_credentials')
          .upsert(
            {
              id: row.id,
              vehicle_id: row.vehicleId,
              auto_number: row.autoNumber,
              device_id: row.deviceId,
              token_hash: row.tokenHash,
              token_prefix: row.tokenPrefix,
              expires_at: row.expiresAt,
              revoked_at: null,
              created_at: row.createdAt,
              created_by_operator_id: row.createdByOperatorId,
            },
            { onConflict: 'vehicle_id,device_id' },
          );
        if (error) {
          if (
            /schema cache|does not exist|relation/i.test(error.message) &&
            this.allowMemoryFallback()
          ) {
            this.memory.set(tokenHash, row);
            this.logger.warn(
              `tracking credential table missing — local memory fallback (dev only)`,
            );
          } else {
            this.failPersist(error.message);
          }
        }
      } catch (err) {
        if (err instanceof BadRequestException) throw err;
        if (this.allowMemoryFallback()) {
          this.memory.set(tokenHash, row);
          this.logger.warn(
            `tracking credential upsert fell back to memory: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        } else {
          this.failPersist(
            err instanceof Error ? err.message : String(err),
          );
        }
      }
    } else if (this.allowMemoryFallback()) {
      this.memory.set(tokenHash, row);
    } else {
      this.failPersist('Supabase is not configured');
    }

    return {
      trackingToken: raw,
      expiresAt,
      vehicleId,
      autoNumber,
      deviceId: did,
    };
  }

  async resolveTrackingToken(token: string): Promise<LocationAuthContext> {
    const t = String(token || '').trim();
    if (!t.startsWith(TOKEN_PREFIX)) {
      throw new UnauthorizedException('Invalid tracking token');
    }
    const tokenHash = this.hash(t);
    let row = this.memory.get(tokenHash) || null;

    if (!row && this.supabase.isConfigured) {
      try {
        const { data, error } = await this.supabase.client
          .from('cms_device_tracking_credentials')
          .select('*')
          .eq('token_hash', tokenHash)
          .maybeSingle();
        if (error && !/schema cache|does not exist|relation/i.test(error.message)) {
          this.logger.warn(`tracking lookup failed: ${error.message}`);
        }
        if (data) {
          row = {
            id: String(data.id),
            vehicleId: String(data.vehicle_id),
            autoNumber: String(data.auto_number),
            deviceId: String(data.device_id),
            tokenHash: String(data.token_hash),
            tokenPrefix: String(data.token_prefix || ''),
            expiresAt: String(data.expires_at),
            revokedAt: data.revoked_at ? String(data.revoked_at) : null,
            createdAt: String(data.created_at),
            lastUsedAt: data.last_used_at ? String(data.last_used_at) : null,
            createdByOperatorId: data.created_by_operator_id
              ? String(data.created_by_operator_id)
              : null,
          };
        }
      } catch (err) {
        this.logger.warn(
          `tracking resolve error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (!row) throw new UnauthorizedException('Tracking credential not found');
    if (row.revokedAt) {
      throw new UnauthorizedException('Tracking credential revoked');
    }
    if (Date.parse(row.expiresAt) <= Date.now()) {
      throw new UnauthorizedException('Tracking credential expired');
    }

    void this.touchLastUsed(row);

    return {
      kind: 'tracking',
      vehicleId: row.vehicleId,
      autoNumber: row.autoNumber,
      deviceId: row.deviceId,
      credentialId: row.id,
      screenId: null,
      operatorId: row.createdByOperatorId,
    };
  }

  async revokeToken(token: string): Promise<{ revoked: boolean }> {
    const t = String(token || '').trim();
    if (!t.startsWith(TOKEN_PREFIX)) {
      throw new BadRequestException('Invalid tracking token');
    }
    const tokenHash = this.hash(t);
    const now = new Date().toISOString();
    const mem = this.memory.get(tokenHash);
    if (mem) {
      mem.revokedAt = now;
      this.memory.set(tokenHash, mem);
    }
    if (this.supabase.isConfigured) {
      try {
        await this.supabase.client
          .from('cms_device_tracking_credentials')
          .update({ revoked_at: now })
          .eq('token_hash', tokenHash)
          .is('revoked_at', null);
      } catch (err) {
        this.logger.warn(
          `tracking revoke error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return { revoked: true };
  }

  async revokeForDevice(vehicleId: string, deviceId: string): Promise<void> {
    const now = new Date().toISOString();
    for (const [hash, row] of this.memory) {
      if (
        row.vehicleId === vehicleId &&
        row.deviceId === deviceId &&
        !row.revokedAt
      ) {
        row.revokedAt = now;
        this.memory.set(hash, row);
      }
    }
    if (!this.supabase.isConfigured) return;
    try {
      await this.supabase.client
        .from('cms_device_tracking_credentials')
        .update({ revoked_at: now })
        .eq('vehicle_id', vehicleId)
        .eq('device_id', deviceId)
        .is('revoked_at', null);
    } catch (_) {
      /* ignore */
    }
  }

  private async touchLastUsed(row: TrackingCredentialRecord) {
    const now = new Date().toISOString();
    row.lastUsedAt = now;
    this.memory.set(row.tokenHash, row);
    if (!this.supabase.isConfigured) return;
    try {
      await this.supabase.client
        .from('cms_device_tracking_credentials')
        .update({ last_used_at: now })
        .eq('id', row.id);
    } catch (_) {
      /* ignore */
    }
  }

  static isTrackingToken(token: string): boolean {
    return String(token || '').trim().startsWith(TOKEN_PREFIX);
  }
}
