import { S3Client } from '@aws-sdk/client-s3';

/** Where the worker's S3-compatible storage is, from S3_* variables shared by every bucket. */
export interface S3ConnectionOptions {
  endpoint?: string | undefined;
  region?: string | undefined;
  accessKeyId?: string | undefined;
  secretAccessKey?: string | undefined;
}

export function s3ConnectionFromEnv(env: NodeJS.ProcessEnv = process.env): S3ConnectionOptions {
  return {
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  };
}

/** An S3 client; path-style when an endpoint is set (SeaweedFS locally and on the VPS). */
export function createS3Client(options: S3ConnectionOptions): S3Client {
  return new S3Client({
    region: options.region ?? 'us-east-1',
    ...(options.endpoint && { endpoint: options.endpoint, forcePathStyle: true }),
    ...(options.accessKeyId &&
      options.secretAccessKey && {
        credentials: {
          accessKeyId: options.accessKeyId,
          secretAccessKey: options.secretAccessKey,
        },
      }),
  });
}
