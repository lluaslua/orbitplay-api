import { createHash } from 'node:crypto';
import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../common/decorators/public.decorator';

/** O protocolo que o app desktop registra no sistema (`electron/main.ts`, `setAsDefaultProtocolClient`). */
const ESQUEMA_DO_APP = 'orbitplay';

const ESTILO = `body{margin:0;min-height:100vh;display:grid;place-items:center;background:#080321;color:#fff;font-family:system-ui,sans-serif;text-align:center}
main{max-width:420px;padding:24px}h1{font-size:28px;margin:0 0 12px}p{line-height:1.5;margin:0 0 24px;color:#d6d3ee}
a{display:inline-block;padding:14px 28px;border-radius:8px;background:linear-gradient(110deg,#9060ef,#1e93f8);color:#fff;text-decoration:none;font-weight:600}`;

/**
 * Lê o fragmento (`#/reset-password?token=...`) e abre o app pelo protocolo. O token só existe depois do `#`: o
 * navegador não o envia ao servidor, então ele não aparece em log nenhum. Só esse formato é aceito.
 */
const SCRIPT = `var m=/^#\\/reset-password\\?token=([A-Za-z0-9_-]{20,128})$/.exec(location.hash);
var a=document.getElementById('abrir');
if(m){var alvo='${ESQUEMA_DO_APP}://reset-password?token='+m[1];a.href=alvo;location.href=alvo;}
else{document.getElementById('titulo').textContent='Este link está incompleto';
document.getElementById('texto').textContent='Peça um novo em "Esqueci minha senha", dentro do OrbitPlay.';a.style.display='none';}`;

const sha = (texto: string): string => `'sha256-${createHash('sha256').update(texto).digest('base64')}'`;

const PAGINA = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>OrbitPlay</title>
<style>${ESTILO}</style>
</head>
<body>
<main>
<h1 id="titulo">Abrindo o OrbitPlay…</h1>
<p id="texto">Se o app não abrir sozinho, clique no botão. Você precisa ter o OrbitPlay instalado neste computador.</p>
<a id="abrir" href="#">Abrir o OrbitPlay</a>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;

/** A única página que a API serve em HTML, com a CSP própria que libera só este estilo e este script (por hash). */
const POLITICA = `default-src 'none'; style-src ${sha(ESTILO)}; script-src ${sha(SCRIPT)}; frame-ancestors 'none'`;

/**
 * O link do e-mail de recuperação de senha e de convite: `APP_URL/#/reset-password?token=...`. Em produção `APP_URL`
 * aponta para esta página (`https://<api>/api/open`), que reabre o link no app desktop (`orbitplay://`).
 */
@Public()
@Controller('open')
export class OpenAppController {
  @Get()
  abrir(@Res() response: Response): void {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Content-Security-Policy', POLITICA);
    response.setHeader('Cache-Control', 'no-store');
    response.send(PAGINA);
  }
}
