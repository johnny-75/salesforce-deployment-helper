import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth.config.js';
import { GITHUB_APP_CONFIG, loadGitHubAppConfig } from '../auth/github-app.js';
import {
  GitInstallationsController,
  RepoConnectionsController,
} from './git-connections.controller.js';
import { GITHUB_FETCH, GitConnectionsService } from './git-connections.service.js';
import { GitHubWebhooksController } from './github-webhooks.controller.js';
import { GitHubWebhooksService } from './github-webhooks.service.js';
import { createGitSyncQueue, GIT_SYNC_QUEUE, type GitSyncQueue } from './sync-queue.js';

@Module({
  controllers: [GitInstallationsController, RepoConnectionsController, GitHubWebhooksController],
  providers: [
    GitConnectionsService,
    GitHubWebhooksService,
    { provide: GIT_SYNC_QUEUE, useFactory: () => createGitSyncQueue() },
    { provide: GITHUB_FETCH, useValue: (...args: Parameters<typeof fetch>) => fetch(...args) },
    {
      provide: GITHUB_APP_CONFIG,
      inject: [AUTH_CONFIG],
      useFactory: (auth: AuthConfig) => loadGitHubAppConfig(auth.apiPublicUrl),
    },
  ],
})
export class GitConnectionsModule implements OnApplicationShutdown {
  constructor(@Inject(GIT_SYNC_QUEUE) private readonly syncs: GitSyncQueue) {}

  async onApplicationShutdown(): Promise<void> {
    await this.syncs.close();
  }
}
