import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { createManifestQueue, MANIFEST_QUEUE, type ManifestQueue } from './manifest-queue.js';
import {
  createProdRetrievalQueue,
  PROD_RETRIEVAL_JOB_QUEUE,
  type ProdRetrievalQueue,
} from './prod-retrieval-queue.js';
import { ProdRetrievalsService } from './prod-retrievals.service.js';
import { ProjectReleasesController, ReleasesController } from './releases.controller.js';
import { ReleasesService } from './releases.service.js';

@Module({
  controllers: [ReleasesController, ProjectReleasesController],
  providers: [
    ReleasesService,
    ProdRetrievalsService,
    { provide: MANIFEST_QUEUE, useFactory: () => createManifestQueue() },
    { provide: PROD_RETRIEVAL_JOB_QUEUE, useFactory: () => createProdRetrievalQueue() },
  ],
})
export class ReleasesModule implements OnApplicationShutdown {
  constructor(
    @Inject(MANIFEST_QUEUE) private readonly queue: ManifestQueue,
    @Inject(PROD_RETRIEVAL_JOB_QUEUE) private readonly retrievalQueue: ProdRetrievalQueue,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.queue.close(), this.retrievalQueue.close()]);
  }
}
