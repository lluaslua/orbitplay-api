// Postgres local do projeto (.pgdata, porta 5433): `node scripts/db.mjs up|down|status`.
// O pg_ctl vem de PG_CTL, do PATH ou da pasta padrão da instalação (Windows, macOS/Homebrew, Linux).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function acharPgCtl() {
  if (process.env.PG_CTL) return process.env.PG_CTL;
  const teste = spawnSync('pg_ctl', ['--version']);
  if (!teste.error) return 'pg_ctl';
  const pastas = [
    'C:/Program Files/PostgreSQL',
    '/Library/PostgreSQL',
    '/usr/lib/postgresql',
    '/opt/homebrew/opt/postgresql@17/bin',
  ];
  for (const base of pastas) {
    if (!existsSync(base)) continue;
    const exe = process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl';
    const direto = join(base, exe);
    if (existsSync(direto)) return direto;
    const versoes = readdirSync(base).sort((a, b) => Number(b) - Number(a));
    for (const v of versoes) {
      const caminho = join(base, v, 'bin', exe);
      if (existsSync(caminho)) return caminho;
    }
  }
  console.error('pg_ctl não encontrado. Instale o PostgreSQL ou defina PG_CTL com o caminho do executável.');
  process.exit(1);
}

const comandos = {
  up: ['-D', '.pgdata', '-o', '-p 5433', '-l', 'postgres-local.log', '-w', 'start'],
  down: ['-D', '.pgdata', 'stop'],
  status: ['-D', '.pgdata', 'status'],
};
const acao = process.argv[2];
if (!comandos[acao]) {
  console.error('Uso: node scripts/db.mjs up|down|status');
  process.exit(1);
}
process.exit(spawnSync(acharPgCtl(), comandos[acao], { stdio: 'inherit' }).status ?? 1);
