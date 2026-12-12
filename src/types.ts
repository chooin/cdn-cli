export interface Rule {
  from: string;
  to: string;
  ignore?: string[] | null;
  noCache?: string[] | null;
  lastUpload?: string[] | null;
  optional?: boolean;
}

export interface UploadFile {
  from: string;
  to: string;
  isLastUpload: boolean;
  isNoCache: boolean;
}

export type Put = (file: UploadFile) => Promise<void>;

export type Uploader = { put: Put; close?(): void };

interface StorageCredentials {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface S3Storage extends StorageCredentials {
  type: 's3';
  endpoint?: string;
  forcePathStyle?: boolean;
  overwrite?: boolean;
  requestTimeoutMs?: number;
}

export interface OssStorage extends StorageCredentials {
  type: 'aliyun';
  endpoint?: string;
  cname?: boolean;
  requestTimeoutMs?: number;
}

export type Storage = OssStorage | S3Storage;

export type Target = Storage['type'];

export interface DeployOptions {
  dryRun?: boolean;
  concurrency?: number;
  retry?: number;
}

export interface Config {
  rules: Rule[];
  environments: Record<string, { type: Target; [key: string]: unknown }>;
  concurrency?: number;
  retry?: number;
}
