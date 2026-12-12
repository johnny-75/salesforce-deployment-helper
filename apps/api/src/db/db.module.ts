import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Database } from '@sfdh/db';

@Global()
@Module({
  providers: [
    {
      provide: Database,
      useFactory: () => {
        const url = process.env.DATABASE_URL;
        if (!url) {
          throw new Error('DATABASE_URL is not set. Add it to .env (see .env.example).');
        }
        return new Database({ url });
      },
    },
  ],
  exports: [Database],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(Database) private readonly db: Database) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.close();
  }
}
