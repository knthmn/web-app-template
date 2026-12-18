import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vite-plus/test";

import { getDownloadResponseHeaders } from "@/server/services/S3StorageAdapter";
import { useTestDependencies } from "@/server/testUtils";

describe("S3StorageAdapter", () => {
  const { getContainer } = useTestDependencies();

  it("uploads and downloads a file", async () => {
    const storage = getContainer().cradle.storage;
    const key = `test/${randomUUID()}.txt`;

    try {
      await storage.uploadFile(key, Buffer.from("hello"));

      expect((await storage.downloadFile(key)).toString()).toBe("hello");
    } finally {
      await storage.deleteObject(key);
    }
  });

  it("signs a download URL with the configured region", async () => {
    const storage = getContainer().cradle.storage;
    const key = `test/${randomUUID()}.txt`;

    try {
      await storage.uploadFile(key, Buffer.from("hello"));
      const url = new URL(
        await storage.getSignedDownloadUrl({ key, contentType: "text/plain" }),
      );

      expect(url.searchParams.get("X-Amz-Credential")).toContain(
        "/us-east-1/s3/",
      );
      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("hello");
    } finally {
      await storage.deleteObject(key);
    }
  });
});

describe("getDownloadResponseHeaders", () => {
  it.each([
    "text/html",
    "TEXT/HTML; charset=utf-8",
    " text/html",
    "application/xhtml+xml",
    "image/svg+xml",
    "application/xml",
    "text/xml",
    "text/xsl",
    "application/atom+xml",
    "application/javascript",
    "multipart/x-mixed-replace",
    "",
  ])("forces a download for %j", (contentType) => {
    expect(getDownloadResponseHeaders(contentType)).toEqual({
      ResponseContentType: "application/octet-stream",
      ResponseContentDisposition: "attachment",
    });
  });

  it.each(["image/png", "application/pdf", "video/mp4"])(
    "renders %j inline",
    (contentType) => {
      expect(getDownloadResponseHeaders(contentType)).toEqual({
        ResponseContentType: contentType,
      });
    },
  );

  it("normalizes an inline-safe type and keeps only its charset", () => {
    expect(
      getDownloadResponseHeaders(' Text/Plain ; Charset=UTF-8; x="y"'),
    ).toEqual({
      ResponseContentType: "text/plain; charset=UTF-8",
    });
  });

  it("drops a malformed charset", () => {
    expect(
      getDownloadResponseHeaders('text/plain; charset="utf-8\r\nX: y"'),
    ).toEqual({
      ResponseContentType: "text/plain",
    });
  });

  it("uses the filename as an attachment for any type", () => {
    expect(getDownloadResponseHeaders("image/png", "photo.png")).toEqual({
      ResponseContentType: "image/png",
      ResponseContentDisposition: `attachment; filename="photo.png"; filename*=UTF-8''photo.png`,
    });
    expect(getDownloadResponseHeaders("image/svg+xml", "logo.svg")).toEqual({
      ResponseContentType: "application/octet-stream",
      ResponseContentDisposition: `attachment; filename="logo.svg"; filename*=UTF-8''logo.svg`,
    });
  });
});
