import 'reflect-metadata';

const upload = jest.fn().mockResolvedValue(undefined);
const download = jest.fn();
const apagar = jest.fn().mockResolvedValue(undefined);
const destroy = jest.fn();
jest.mock('../../src/common/storage/object-store', () => ({
  ObjectStore: jest.fn().mockImplementation(() => ({ upload, download, delete: apagar, destroy })),
}));

import { ConfigService } from '@nestjs/config';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { StorageService } from '../../src/common/storage/storage.service';

const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const existe = (p: string) => stat(p).then(() => true, () => false);

function config(dir: string, driver: 'local' | 's3'): ConfigService {
  const valores: Record<string, string> = {
    'storage.dir': dir,
    'storage.driver': driver,
    'app.publicApiUrl': 'https://api.exemplo.com/api',
    'storage.s3.endpoint': 'https://abc.supabase.co/storage/v1/s3',
    'storage.s3.region': 'auto',
    'storage.s3.bucket': 'orbitplay',
    'storage.s3.accessKeyId': 'id',
    'storage.s3.secretAccessKey': 'segredo',
    'storage.s3.publicUrl': 'https://abc.supabase.co/storage/v1/object/public/orbitplay',
  };
  return { get: (k: string) => valores[k], getOrThrow: (k: string) => valores[k] } as unknown as ConfigService;
}

describe('StorageService com driver s3', () => {
  let dir: string;
  let storage: StorageService;
  beforeEach(async () => {
    jest.clearAllMocks();
    dir = await mkdtemp(join(tmpdir(), 'orbit-s3-'));
    storage = new StorageService(config(dir, 's3'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('a URL pública aponta para o bucket, não para a API', () => {
    expect(storage.remoto).toBe(true);
    expect(storage.publicUrl('capas/a b.png')).toBe('https://abc.supabase.co/storage/v1/object/public/orbitplay/public/capas/a%20b.png');
  });

  it('arquivo privado sobe para o bucket e continua no disco como cópia de trabalho', async () => {
    const tmp = join(dir, 'tmp-build.zip');
    await writeFile(tmp, ZIP);
    await storage.store(tmp, 'builds/x.zip', 'private');
    expect(upload).toHaveBeenCalledWith('private/builds/x.zip', expect.stringContaining('x.zip'));
    expect(await existe(storage.pathOf('builds/x.zip', 'private'))).toBe(true);
  });

  it('arquivo público sobe e sai do disco (quem serve é o bucket)', async () => {
    const tmp = join(dir, 'tmp-capa.png');
    await writeFile(tmp, PNG);
    await storage.store(tmp, 'capas/c.png', 'public');
    expect(upload).toHaveBeenCalledWith('public/capas/c.png', expect.any(String));
    expect(await existe(storage.pathOf('capas/c.png', 'public'))).toBe(false);
  });

  it('se o envio falha, o arquivo não fica só no disco', async () => {
    upload.mockRejectedValueOnce(new Error('bucket fora'));
    const tmp = join(dir, 'tmp-b.zip');
    await writeFile(tmp, ZIP);
    await expect(storage.store(tmp, 'builds/y.zip', 'private')).rejects.toThrow('bucket fora');
    expect(await existe(storage.pathOf('builds/y.zip', 'private'))).toBe(false);
  });

  it('localPath traz do bucket quando o disco foi apagado, e dá 404 se não existe', async () => {
    download.mockImplementationOnce(async (_k: string, destino: string) => {
      await mkdir(dirname(destino), { recursive: true });
      await writeFile(destino, 'do-bucket');
      return true;
    });
    const caminho = await storage.localPath('builds/z.zip');
    expect(download).toHaveBeenCalledWith('private/builds/z.zip', caminho);
    expect(await readFile(caminho, 'utf8')).toBe('do-bucket');
    await storage.localPath('builds/z.zip');
    expect(download).toHaveBeenCalledTimes(1); // segunda vez: já está no disco

    download.mockResolvedValueOnce(false);
    await expect(storage.localPath('builds/nao.zip')).rejects.toThrow('Arquivo não encontrado');
  });

  it('remove apaga no bucket também, e removeByUrl entende a URL do bucket', async () => {
    await storage.remove('builds/x.zip', 'private');
    expect(apagar).toHaveBeenCalledWith('private/builds/x.zip');
    await storage.removeByUrl('https://abc.supabase.co/storage/v1/object/public/orbitplay/public/capas/c.png');
    expect(apagar).toHaveBeenCalledWith('public/capas/c.png');
  });
});

describe('StorageService local', () => {
  it('não toca em bucket e mantém a URL da API', async () => {
    jest.clearAllMocks();
    const dir = await mkdtemp(join(tmpdir(), 'orbit-local-'));
    const storage = new StorageService(config(dir, 'local'));
    expect(storage.remoto).toBe(false);
    expect(storage.publicUrl('capas/a.png')).toBe('https://api.exemplo.com/api/files/capas/a.png');
    await storage.remove('x.zip', 'private');
    expect(apagar).not.toHaveBeenCalled();
    await rm(dir, { recursive: true, force: true });
  });
});
