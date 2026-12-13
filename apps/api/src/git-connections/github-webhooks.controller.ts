import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { Public, SkipOriginCheck } from '../auth/decorators.js';
import type { AuthRequest } from '../auth/principal.js';
import { GitHubWebhooksService, type WebhookResult } from './github-webhooks.service.js';

function header(request: AuthRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === 'string' ? value : undefined;
}

/**
 * The GitHub App's Webhook URL. Authenticated by the `X-Hub-Signature-256` HMAC of the raw body,
 * not by a session.
 */
@Controller('webhooks')
export class GitHubWebhooksController {
  constructor(@Inject(GitHubWebhooksService) private readonly webhooks: GitHubWebhooksService) {}

  @Post('github')
  @HttpCode(202)
  @Public()
  @SkipOriginCheck()
  async github(
    @Req() request: AuthRequest & { rawBody?: Buffer },
    @Body() payload: unknown,
  ): Promise<{ result: WebhookResult }> {
    const result = await this.webhooks.handle({
      event: header(request, 'x-github-event'),
      deliveryId: header(request, 'x-github-delivery'),
      signature: header(request, 'x-hub-signature-256'),
      rawBody: request.rawBody,
      payload,
    });
    return { result };
  }
}
