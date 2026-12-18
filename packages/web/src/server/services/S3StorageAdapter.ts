import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type PutObjectCommandInput,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import type { Cradle } from "@/server/cradle";

export class S3StorageAdapter {
  private readonly s3;

  constructor(
    private deps: Cradle,
    private opts: {
      credentials?:
        | {
            accessKeyId: string;
            secretAccessKey: string;
          }
        | undefined;
      endpoint: string;
      region: string;
      bucketName: string;
      forcePathStyle?: boolean | undefined;
    },
  ) {
    const { credentials, ...rest } = opts;
    this.s3 = new S3Client({
      ...rest,
      ...(credentials ? { credentials } : {}),
      forcePathStyle: rest.forcePathStyle ?? false,
    });
  }

  public async getMetadata(filePath: string) {
    const command = new HeadObjectCommand({
      Bucket: this.opts.bucketName,
      Key: filePath,
    });
    const response = await this.s3.send(command);
    if (
      !response.ContentType ||
      typeof response.ContentLength !== "number" ||
      !response.ETag
    ) {
      throw new Error("Failed to get metadata");
    }
    return {
      contentType: response.ContentType,
      contentLength: response.ContentLength,
      eTag: response.ETag,
    };
  }

  public async getSignedDownloadUrl(args: {
    key: string;
    contentType: string;
    eTag?: string;
    expiresIn?: number;
    filename?: string;
  }): Promise<string> {
    return await getSignedUrl(
      this.s3,
      new GetObjectCommand({
        Bucket: this.opts.bucketName,
        Key: args.key,
        IfMatch: args.eTag,
        ...getDownloadResponseHeaders(args.contentType, args.filename),
      }),
      { expiresIn: args.expiresIn ?? 60 * 60 },
    );
  }

  public async getSignedUploadUrl(args: {
    key: string;
    contentType?: string;
    contentLength?: number;
    expiresIn?: number;
    allowOverwriteExistingFile?: boolean;
  }): Promise<string> {
    const putCommandInput: PutObjectCommandInput = {
      Bucket: this.opts.bucketName,
      Key: args.key,
    };
    if (args.contentType) {
      putCommandInput.ContentType = args.contentType;
    }
    if (args.contentLength) {
      putCommandInput.ContentLength = args.contentLength;
    }
    if (args.allowOverwriteExistingFile !== true) {
      putCommandInput.IfNoneMatch = "*";
    }
    return await getSignedUrl(this.s3, new PutObjectCommand(putCommandInput), {
      expiresIn: args.expiresIn ?? 60,
    });
  }

  public async uploadFile(key: string, buffer: Buffer): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.opts.bucketName,
      Key: key,
      Body: buffer,
    });
    const response = await this.s3.send(command);
    const etag = response.ETag;
    if (!etag) {
      throw new Error("Failed to retrieve ETag");
    }
    return etag;
  }

  public async downloadFile(
    key: string,
    range?: { start: number; end?: number | undefined },
  ): Promise<Buffer> {
    const command = new GetObjectCommand({
      Bucket: this.opts.bucketName,
      Key: key,
      Range: range
        ? `bytes=${range.start.toString()}-${range.end?.toString() ?? ""}`
        : undefined,
    });
    const response = await this.s3.send(command);
    if (!response.Body) {
      throw new Error("Failed to download file");
    }
    return Buffer.from(await response.Body.transformToByteArray());
  }

  public async listObjects(
    prefix: string,
  ): Promise<Array<{ key: string; lastModified: Date | undefined }>> {
    const objects: Array<{ key: string; lastModified: Date | undefined }> = [];
    let continuationToken: string | undefined;

    do {
      const response = await this.s3.send(
        new ListObjectsV2Command({
          Bucket: this.opts.bucketName,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );

      for (const object of response.Contents ?? []) {
        if (object.Key) {
          objects.push({
            key: object.Key,
            lastModified: object.LastModified,
          });
        }
      }

      continuationToken = response.IsTruncated
        ? response.NextContinuationToken
        : undefined;
    } while (continuationToken);

    return objects;
  }

  public async deleteObject(key: string): Promise<void> {
    const command = new DeleteObjectCommand({
      Bucket: this.opts.bucketName,
      Key: key,
    });
    await this.s3.send(command);
  }
}

const INLINE_SAFE_TYPES = new Set([
  "application/pdf",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/plain",
  "video/mp4",
  "video/ogg",
  "video/webm",
]);

// Reflecting a caller-supplied content type would let stored content execute
// as a document on the bucket origin, so only known-inert types render inline.
export function getDownloadResponseHeaders(
  contentType: string,
  filename?: string,
): { ResponseContentType: string; ResponseContentDisposition?: string } {
  const [rawEssence = "", ...parameters] = contentType.split(";");
  const essence = rawEssence.trim().toLowerCase();
  const isInlineSafe = INLINE_SAFE_TYPES.has(essence);
  const charset = parameters
    .map((parameter) => /^\s*charset=([\w.:-]+)\s*$/i.exec(parameter)?.[1])
    .find((value) => value !== undefined);
  const disposition = filename
    ? getContentDisposition(filename)
    : isInlineSafe
      ? undefined
      : "attachment";

  return {
    ResponseContentType: isInlineSafe
      ? charset
        ? `${essence}; charset=${charset}`
        : essence
      : "application/octet-stream",
    ...(disposition ? { ResponseContentDisposition: disposition } : {}),
  };
}

function getContentDisposition(filename: string): string {
  const asciiFallback = filename
    .replace(/[^\u0020-\u007E]/g, "_")
    .replace(/["\\]/g, "_");
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
