import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthGuard } from './auth.guard.js';
import { Authenticator, DevHeaderAuthenticator } from './authenticator.js';

@Global()
@Module({
  providers: [
    { provide: Authenticator, useClass: DevHeaderAuthenticator },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [Authenticator],
})
export class AuthModule {}
