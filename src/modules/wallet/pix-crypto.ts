import { pixEncryptionSecret } from '../../config/env';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const PREFIXO = 'enc:v1:';

/**
 * Chave de 32 bytes: `PIX_ENCRYPTION_KEY` e, sem ela, derivada do `JWT_SECRET`.
 * Trocar a chave deixa os saques antigos ilegíveis (a tela mostra "••••").
 */
function chave(): Buffer {
  const segredo = pixEncryptionSecret();
  return createHash('sha256').update(`pix:${segredo}`).digest();
}

/** Chave Pix cifrada (AES-256-GCM) para guardar no banco: um dump do banco não entrega as chaves. */
export function encryptPixKey(valor: string): string {
  const iv = randomBytes(12);
  const cifra = createCipheriv('aes-256-gcm', chave(), iv);
  const dados = Buffer.concat([cifra.update(valor, 'utf8'), cifra.final()]);
  return `${PREFIXO}${iv.toString('base64')}:${cifra.getAuthTag().toString('base64')}:${dados.toString('base64')}`;
}

/** Devolve a chave original. Valor antigo, gravado sem cifra, passa como está. */
export function decryptPixKey(guardado: string): string {
  if (!guardado.startsWith(PREFIXO)) return guardado;
  try {
    const [iv, tag, dados] = guardado.slice(PREFIXO.length).split(':').map((p) => Buffer.from(p, 'base64'));
    const decifra = createDecipheriv('aes-256-gcm', chave(), iv);
    decifra.setAuthTag(tag);
    return Buffer.concat([decifra.update(dados), decifra.final()]).toString('utf8');
  } catch {
    return '';
  }
}
