import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { createManifestQueue, MANIFEST_QUEUE, type ManifestQueue } from './manifest-queue.js';
import { ProjectReleasesController, ReleasesController } from './releases.controller.js';
import { ReleasesService } from './releases.service.js';

@Module({
  controllers: [ReleasesController, ProjectReleasesController],
  providers: [
    ReleasesService,
    { provide: MANIFEST_QUEUE, useFactory: () => createManifestQueue() },
  ],
})
export class ReleasesModule implements OnApplicationShutdown {
  constructor(@Inject(MANIFEST_QUEUE) private readonly queue: ManifestQueue) {}

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }
}
