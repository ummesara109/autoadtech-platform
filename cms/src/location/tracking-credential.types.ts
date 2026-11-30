export type TrackingCredentialRecord = {
  id: string;
  vehicleId: string;
  autoNumber: string;
  deviceId: string;
  tokenHash: string;
  tokenPrefix: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  createdByOperatorId: string | null;
};

/** Resolved auth for GPS ingest — OTP session or device tracking token. */
export type LocationAuthContext = {
  kind: 'otp' | 'tracking';
  vehicleId: string;
  autoNumber: string;
  screenId?: string | null;
  deviceId?: string | null;
  operatorId?: string | null;
  credentialId?: string | null;
};
