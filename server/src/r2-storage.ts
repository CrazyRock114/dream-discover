/**
 * Cloudflare R2 (S3-compatible) Storage Client（预留归档模块）
 *
 * - 修复空 R2_ENDPOINT 经 normalizeEndpoint("") 变为 "https://" 绕过非空检查的 Bug
 * - 惰性读取环境变量；净化对象 Key 防止路径穿越；移除暴露内部 Account ID 的预签名失败回退
 */
import crypto from "crypto";
import path from "path";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export function normalizeEndpoint(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  let endpoint = trimmed;
  if (!endpoint.startsWith("http://") && !endpoint.startsWith("https://")) {
    endpoint = "https://" + endpoint;
  }
  return endpoint.replace(/\/+$/, "");
}

function getR2Config() {
  return {
    endpoint: normalizeEndpoint(process.env.R2_ENDPOINT || ""),
    accessKeyId: process.env.R2_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || "",
    bucketName: process.env.R2_BUCKET_NAME || "",
    publicUrl: (process.env.R2_PUBLIC_URL || "").trim().replace(/\/+$/, ""),
  };
}

let cachedClient: S3Client | null = null;
let cachedSig = "";

function getR2Client(): { client: S3Client; bucketName: string; publicUrl: string } {
  const cfg = getR2Config();
  if (!cfg.endpoint || !cfg.accessKeyId || !cfg.secretAccessKey || !cfg.bucketName) {
    throw new Error("R2 storage is not configured");
  }

  const sig = `${cfg.endpoint}|${cfg.accessKeyId.slice(0, 6)}|${cfg.bucketName}`;
  if (!cachedClient || cachedSig !== sig) {
    cachedClient = new S3Client({
      region: "auto",
      endpoint: cfg.endpoint,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
    });
    cachedSig = sig;
  }

  return { client: cachedClient, bucketName: cfg.bucketName, publicUrl: cfg.publicUrl };
}

function sanitizeExtension(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase().replace(/[^a-z0-9.]/g, "");
  return ext.length > 1 && ext.length <= 8 ? ext : ".m4a";
}

export async function uploadFile(params: {
  fileContent: Buffer;
  fileName: string;
  contentType?: string;
}): Promise<string> {
  const { client, bucketName } = getR2Client();
  const ext = sanitizeExtension(params.fileName);
  const key = `dream-audio/${Date.now()}-${crypto.randomUUID()}${ext}`;

  await client.send(
    new PutObjectCommand({
      Bucket: bucketName,
      Key: key,
      Body: params.fileContent,
      ContentType: params.contentType || "application/octet-stream",
      ContentDisposition: "attachment",
    })
  );
  return key;
}

export async function generatePresignedUrl(params: {
  key: string;
  expireTime?: number;
}): Promise<string> {
  const { client, bucketName, publicUrl } = getR2Client();
  if (publicUrl) {
    return `${publicUrl}/${params.key.replace(/^\/+/, "")}`;
  }

  const command = new GetObjectCommand({
    Bucket: bucketName,
    Key: params.key,
  });

  return getSignedUrl(client, command, {
    expiresIn: params.expireTime || 3600,
  });
}

export async function readFile(params: { key: string }): Promise<Buffer> {
  const { client, bucketName } = getR2Client();
  const response = await client.send(
    new GetObjectCommand({
      Bucket: bucketName,
      Key: params.key,
    })
  );
  const bytes = await response.Body?.transformToByteArray();
  return Buffer.from(bytes || []);
}

export async function deleteFile(params: { key: string }): Promise<boolean> {
  const { client, bucketName } = getR2Client();
  await client.send(
    new DeleteObjectCommand({
      Bucket: bucketName,
      Key: params.key,
    })
  );
  return true;
}

export async function fileExists(params: { key: string }): Promise<boolean> {
  try {
    const { client, bucketName } = getR2Client();
    await client.send(
      new HeadObjectCommand({
        Bucket: bucketName,
        Key: params.key,
      })
    );
    return true;
  } catch {
    return false;
  }
}
