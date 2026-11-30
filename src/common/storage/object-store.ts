import {
  DeleteObjectCommand,
  GetObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, extname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** Como falar com o armazenamento de objetos (S3, R2, Supabase Storage, Backblaze, MinIO...). */
export interface ObjectStoreConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Endereços no formato `bucket.host/chave` (S3 da AWS) em vez de `host/bucket/chave`. O padrão é `host/bucket/chave`. */
  virtualHostedStyle?: boolean;
}

const TIPOS: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.zip': 'application/zip',
};

const PARTE_BYTES = 8 * 1024 * 1024;

/**
 * Envelope fino sobre o cliente S3: guardar um arquivo do disco, trazê-lo de volta e apagá-lo. Existe para a
 * hospedagem gratuita, onde o disco da API é apagado a cada reinício: o disco vira só uma cópia de trabalho e
 * o objeto no bucket é o que vale. Arquivos grandes (builds) sobem em partes, em stream, sem passar pela memória.
 */
export class ObjectStore {
  private readonly client: S3Client;

  constructor(private readonly config: ObjectStoreConfig) {
    const opcoes: S3ClientConfig = {
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: !config.virtualHostedStyle,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    };
    this.client = new S3Client(opcoes);
  }

  /** Sobe o arquivo do disco para a chave (multipart a partir de 8 MB). */
  async upload(key: string, caminho: string): Promise<void> {
    const upload = new Upload({
      client: this.client,
      params: {
        Bucket: this.config.bucket,
        Key: key,
        Body: createReadStream(caminho),
        ContentType: TIPOS[extname(key).toLowerCase()] ?? 'application/octet-stream',
      },
      queueSize: 3,
      partSize: PARTE_BYTES,
    });
    await upload.done();
  }

  /** Traz o objeto para o caminho, em stream. Devolve `false` se ele não existe no bucket. */
  async download(key: string, destino: string): Promise<boolean> {
    let corpo: unknown;
    try {
      const resposta = await this.client.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: key }));
      corpo = resposta.Body;
    } catch (erro) {
      const nome = (erro as { name?: string }).name;
      if (nome === 'NoSuchKey' || nome === 'NotFound') return false;
      throw erro;
    }
    if (!(corpo instanceof Readable)) return false;
    await mkdir(dirname(destino), { recursive: true });
    await pipeline(corpo, createWriteStream(destino));
    return true;
  }

  /** Apaga o objeto. Chave que não existe não é erro. */
  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
  }

  destroy(): void {
    this.client.destroy();
  }
}
