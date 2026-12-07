/**
 * Object storage for evidence snapshots: any S3-compatible service (AWS S3, Cloudflare R2,
 * DigitalOcean Spaces, Backblaze B2, SeaweedFS, MinIO …).
 *
 * Objects are private. The bucket is never public and URLs are never handed to browsers: the API
 * checks the user's access to the camera, then reads the object and sends it. Keys sit under a
 * per-tenant prefix (`tenants/<tenantId>/snapshots/<uuid>.jpg`), so a tenant's footage can be
 * listed, exported or removed as a unit, and a bucket policy or lifecycle rule can target it.
 */
import {
  DeleteObjectsCommand, GetObjectCommand, HeadBucketCommand, NoSuchKey, PutObjectCommand, S3Client,
} from "@aws-sdk/client-s3";
import type { Config } from "../config.js";

export interface ObjectStore {
  readonly kind: "s3";
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Null when the object does not exist. */
  get(key: string): Promise<Buffer | null>;
  /** Deletes up to 1000 keys; returns the keys that failed. Missing keys count as deleted. */
  deleteMany(keys: string[]): Promise<{ key: string; error: string }[]>;
  check(): Promise<void>;
}

export class S3ObjectStore implements ObjectStore {
  readonly kind = "s3" as const;
  private readonly client: S3Client;
  private readonly sse?: "AES256" | "aws:kms";

  constructor(private readonly bucket: string, opts: {
    endpoint?: string; region: string; accessKeyId?: string; secretAccessKey?: string;
    forcePathStyle: boolean; serverSideEncryption?: "AES256" | "aws:kms";
  }) {
    this.client = new S3Client({
      region: opts.region,
      endpoint: opts.endpoint,
      forcePathStyle: opts.forcePathStyle,
      credentials: opts.accessKeyId && opts.secretAccessKey
        ? { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey } : undefined,
      maxAttempts: 3,
    });
    this.sse = opts.serverSideEncryption;
  }

  async put(key: string, body: Buffer, contentType: string) {
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket, Key: key, Body: body, ContentType: contentType, ContentLength: body.length,
      CacheControl: "private, no-store",
      ...(this.sse ? { ServerSideEncryption: this.sse } : {}),
    }));
  }

  async get(key: string) {
    try {
      const r = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return Buffer.from(await r.Body!.transformToByteArray());
    } catch (err) {
      if (err instanceof NoSuchKey || (err as { name?: string }).name === "NoSuchKey") return null;
      throw err;
    }
  }

  async deleteMany(keys: string[]) {
    if (!keys.length) return [];
    const r = await this.client.send(new DeleteObjectsCommand({
      Bucket: this.bucket, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
    }));
    return (r.Errors ?? []).filter((e) => e.Code !== "NoSuchKey").map((e) => ({ key: e.Key ?? "", error: `${e.Code}: ${e.Message}` }));
  }

  async check() {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }
}

export function createObjectStore(config: Config): ObjectStore | null {
  if (config.STORAGE_DRIVER !== "s3") return null;
  return new S3ObjectStore(config.S3_BUCKET!, {
    endpoint: config.S3_ENDPOINT,
    region: config.S3_REGION,
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    serverSideEncryption: config.S3_SERVER_SIDE_ENCRYPTION,
  });
}

export const snapshotObjectKey = (tenantId: string, id: string) => `tenants/${tenantId}/snapshots/${id}.jpg`;
