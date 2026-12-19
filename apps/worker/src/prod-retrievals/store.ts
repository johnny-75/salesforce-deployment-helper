import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutBucketLifecycleConfigurationCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { createS3Client, type S3ConnectionOptions, s3ConnectionFromEnv } from '../storage/s3.js';

/** Storage for production metadata the worker retrieved, already encrypted with the tenant key. */
export interface MetadataStore {
  /** `sha256Hex` is of `body`; S3 refuses an upload that does not match it. */
  put(key: string, body: Buffer, sha256Hex: string): Promise<void>;
  get(key: string): Promise<Buffer>;
}

export interface S3MetadataStoreOptions extends S3ConnectionOptions {
  bucket: string;
  /** Retrieved files are deleted by a bucket lifecycle rule after this many days. */
  retentionDays: number;
}

/** Read from the environment; null when no bucket is set (retrievals then fail with a fix). */
export function s3MetadataStoreOptions(
  env: NodeJS.ProcessEnv = process.env,
): S3MetadataStoreOptions | null {
  const bucket = env.S3_METADATA_BUCKET;
  if (!bucket) return null;
  const retentionDays = Number(env.PROD_RETRIEVAL_RETENTION_DAYS ?? 30);
  if (!Number.isInteger(retentionDays) || retentionDays < 1) {
    throw new Error('PROD_RETRIEVAL_RETENTION_DAYS must be a whole number of days, 1 or more.');
  }
  return { bucket, retentionDays, ...s3ConnectionFromEnv(env) };
}

/** Where a retrieval batch's encrypted zip is stored. */
export function retrievalObjectKey(tenantId: string, retrievalId: string, index: number): string {
  return `tenants/${tenantId}/prod-retrievals/${retrievalId}/batch-${index}.zip.enc`;
}

export class S3MetadataStore implements MetadataStore {
  readonly #s3: S3Client;

  constructor(private readonly options: S3MetadataStoreOptions) {
    this.#s3 = createS3Client(options);
  }

  get bucket(): string {
    return this.options.bucket;
  }

  /**
   * Creates the bucket if it is missing, and sets the rule that deletes retrieved files after the
   * retention period. Returns what it could not do, for the worker to log; never throws.
   */
  async ensureBucket(): Promise<string[]> {
    const { bucket, retentionDays } = this.options;
    const problems: string[] = [];
    try {
      await this.#s3.send(new HeadBucketCommand({ Bucket: bucket }));
    } catch {
      try {
        await this.#s3.send(new CreateBucketCommand({ Bucket: bucket }));
      } catch (err) {
        problems.push(`bucket "${bucket}" is missing and could not be created (${String(err)})`);
        return problems;
      }
    }
    try {
      await this.#s3.send(
        new PutBucketLifecycleConfigurationCommand({
          Bucket: bucket,
          LifecycleConfiguration: {
            Rules: [
              {
                ID: 'expire-prod-retrievals',
                Status: 'Enabled',
                Filter: { Prefix: 'tenants/' },
                Expiration: { Days: retentionDays },
              },
            ],
          },
        }),
      );
    } catch (err) {
      problems.push(
        `could not set the ${retentionDays}-day expiry rule on "${bucket}" (${String(err)}); set it on the bucket by hand`,
      );
    }
    return problems;
  }

  async put(key: string, body: Buffer, sha256Hex: string): Promise<void> {
    await this.#s3.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: key,
        Body: body,
        ContentType: 'application/octet-stream',
        ChecksumSHA256: Buffer.from(sha256Hex, 'hex').toString('base64'),
      }),
    );
  }

  async get(key: string): Promise<Buffer> {
    const res = await this.#s3.send(
      new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
    );
    if (!res.Body) throw new Error(`Stored metadata ${key} has no content.`);
    return Buffer.from(await res.Body.transformToByteArray());
  }
}
