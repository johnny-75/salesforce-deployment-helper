import {
  CreateBucketCommand,
  GetObjectCommand,
  GetObjectLockConfigurationCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

export type LockMode = 'COMPLIANCE' | 'GOVERNANCE';

/** Write-once object storage for audit exports. */
export interface AuditStore {
  /** Fails with a cause and a fix when the bucket is missing or has no Object Lock. */
  assertReady(): Promise<void>;
  putLocked(key: string, body: Buffer, contentType: string, sha256Hex: string): Promise<void>;
  get(key: string): Promise<Buffer>;
}

export interface S3AuditStoreOptions {
  bucket: string;
  retentionDays: number;
  lockMode: LockMode;
  endpoint?: string | undefined;
  region?: string | undefined;
  accessKeyId?: string | undefined;
  secretAccessKey?: string | undefined;
}

/** Read from the environment; null when audit export is not configured. */
export function s3AuditStoreOptions(
  env: NodeJS.ProcessEnv = process.env,
): S3AuditStoreOptions | null {
  const bucket = env.S3_AUDIT_BUCKET;
  if (!bucket) return null;
  const retentionDays = Number(env.AUDIT_EXPORT_RETENTION_DAYS ?? 365);
  if (!Number.isInteger(retentionDays) || retentionDays < 1) {
    throw new Error('AUDIT_EXPORT_RETENTION_DAYS must be a whole number of days, 1 or more.');
  }
  const lockMode = (env.AUDIT_EXPORT_LOCK_MODE ?? 'COMPLIANCE').toUpperCase();
  if (lockMode !== 'COMPLIANCE' && lockMode !== 'GOVERNANCE') {
    throw new Error('AUDIT_EXPORT_LOCK_MODE must be COMPLIANCE or GOVERNANCE.');
  }
  return {
    bucket,
    retentionDays,
    lockMode,
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  };
}

export class S3AuditStore implements AuditStore {
  readonly #s3: S3Client;

  constructor(private readonly options: S3AuditStoreOptions) {
    this.#s3 = new S3Client({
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

  async assertReady(): Promise<void> {
    const { bucket } = this.options;
    try {
      const lock = await this.#s3.send(new GetObjectLockConfigurationCommand({ Bucket: bucket }));
      if (lock.ObjectLockConfiguration?.ObjectLockEnabled === 'Enabled') return;
    } catch (err) {
      throw new Error(
        `Audit export bucket "${bucket}" is missing or has no Object Lock (${String(err)}). ` +
          'Create it with Object Lock enabled: run `node dist/audit-export/cli.js create-bucket` in the worker (locally: `pnpm --filter @sfdh/worker audit:create-bucket`).',
        { cause: err },
      );
    }
    throw new Error(
      `Audit export bucket "${bucket}" does not have Object Lock enabled. ` +
        'Object Lock can only be turned on when a bucket is created: create a new bucket with it and set S3_AUDIT_BUCKET.',
    );
  }

  /** Creates the bucket with Object Lock if it does not exist. Never changes an existing bucket. */
  async createBucket(): Promise<'created' | 'exists'> {
    const { bucket } = this.options;
    try {
      await this.#s3.send(new HeadBucketCommand({ Bucket: bucket }));
      return 'exists';
    } catch {
      await this.#s3.send(
        new CreateBucketCommand({ Bucket: bucket, ObjectLockEnabledForBucket: true }),
      );
      return 'created';
    }
  }

  async putLocked(
    key: string,
    body: Buffer,
    contentType: string,
    sha256Hex: string,
  ): Promise<void> {
    const retainUntil = new Date(Date.now() + this.options.retentionDays * 86_400_000);
    await this.#s3.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        // S3 checks the upload against this, so a corrupted upload is refused.
        ChecksumSHA256: Buffer.from(sha256Hex, 'hex').toString('base64'),
        ObjectLockMode: this.options.lockMode,
        ObjectLockRetainUntilDate: retainUntil,
      }),
    );
  }

  async get(key: string): Promise<Buffer> {
    const res = await this.#s3.send(
      new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
    );
    if (!res.Body) throw new Error(`Audit export ${key} has no content.`);
    return Buffer.from(await res.Body.transformToByteArray());
  }
}
