import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { createEmailQueue, EMAIL_QUEUE_TOKEN, type EmailQueue } from './email-queue.js';

/** The one email channel: any module can inject {@link EMAIL_QUEUE_TOKEN} to send an email. */
@Global()
@Module({
  providers: [{ provide: EMAIL_QUEUE_TOKEN, useFactory: () => createEmailQueue() }],
  exports: [EMAIL_QUEUE_TOKEN],
})
export class EmailModule implements OnApplicationShutdown {
  constructor(@Inject(EMAIL_QUEUE_TOKEN) private readonly queue: EmailQueue) {}

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }
}
