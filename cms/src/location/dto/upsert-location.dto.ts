import {
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class UpsertLocationDto {
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat!: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  accuracy?: number;

  /** Ground speed in km/h when the device reports it. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(300)
  speedKmh?: number;

  /** Course over ground in degrees (0–360). */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(360)
  headingDeg?: number;

  @IsOptional()
  @IsString()
  recordedAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  deviceId?: string;

  /** Groups route points for one continuous tracking run. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  trackingSessionId?: string;

  /** Client-reported source tag (e.g. android_fgs, ios_core_location, browser). */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  locationSource?: string;
}
