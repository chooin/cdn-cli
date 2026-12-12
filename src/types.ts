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

export interface S3Storage {
  type: 's3';
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string;
  forcePathStyle?: boolean;
  overwrite?: boolean;
}

export type Storage =
  | {
      type: 'aliyun';
      region: string;
      bucket: string;
      accessKeyId: string;
      accessKeySecret: string;
    }
  | {
      type: 'qiniu';
      overwrite: boolean;
      bucket: string;
      accessKey: string;
      secretKey: string;
    }
  | {
      type: 'tencent';
      region: string;
      bucket: string;
      secretId: string;
      secretKey: string;
    };

export type Target = Storage['type'] | 'debug';

export interface DeployOptions {
  dryRun?: boolean;
  concurrency?: number;
}

export interface Config {
  rules: Rule[];
  environments: Record<
    string,
    { type: Target; overwrite?: boolean; [key: string]: unknown }
  >;
  concurrency?: number;
}
