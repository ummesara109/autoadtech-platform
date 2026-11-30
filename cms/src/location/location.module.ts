import { Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { QueueModule } from '../queue/queue.module';
import { AdminGpsClient } from './admin-gps.client';
import { LocationAuthGuard } from './location-auth.guard';
import { LocationController } from './location.controller';
import { LocationService } from './location.service';
import { LocationStore } from './location.store';
import { TrackingCredentialService } from './tracking-credential.service';

@Module({
  imports: [forwardRef(() => AuthModule), forwardRef(() => QueueModule)],
  controllers: [LocationController],
  providers: [
    LocationStore,
    LocationService,
    AdminGpsClient,
    TrackingCredentialService,
    LocationAuthGuard,
  ],
  exports: [LocationService, LocationStore, TrackingCredentialService],
})
export class LocationModule {}
