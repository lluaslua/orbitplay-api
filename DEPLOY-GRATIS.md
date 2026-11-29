# Deploy gratuito: Render (API) + Supabase (banco e arquivos)

Tudo sem cartão. A API dorme após ~15 min sem uso (a primeira requisição depois leva 30–60 s); o banco e os arquivos não.
**Segredos (senhas, chaves) você digita só nos painéis dos serviços, nunca no chat nem no git.**

## 1. Supabase (banco + arquivos)

1. supabase.com → New project. Anote a **senha do banco** e a **região**.
2. **Arquivos:** Storage → New bucket → nome `orbitplay` → marque **Public bucket**.
3. Storage → *S3 Connection*: copie o **Endpoint** e a **Region**; em *Access keys* crie uma chave e guarde `Access key ID` e `Secret access key` (aparece uma vez).
4. **Banco:** botão *Connect* → **Session pooler** (porta 5432) → copie a URI e troque `[YOUR-PASSWORD]` pela senha. Acrescente `?sslmode=require`. Se a senha tiver `@ : / # ?`, troque pelo código `%40 %3A %2F %23 %3F`.
   Forma final: `postgresql://postgres.<ref>:<senha>@aws-0-<regiao>.pooler.supabase.com:5432/postgres?sslmode=require`
   (Use o Session pooler, não a conexão direta: a direta é só IPv6 e o Render free não alcança.)

## 2. Código no GitHub

O Render monta a imagem a partir do repositório. Suba a pasta `orbitplay-api` (com `Dockerfile`, `.dockerignore` e `render.yaml` na raiz do repositório; `.env` **não** entra, já está no `.gitignore`).

## 3. Render (API)

1. render.com → New → **Blueprint** → escolha o repositório. Ele lê o `render.yaml` (plano free).
2. Preencha as variáveis marcadas como "sync: false":

| Variável | Valor |
|---|---|
| `DATABASE_URL` | a URI do passo 1.4 |
| `PUBLIC_API_URL` | `https://<nome-do-servico>.onrender.com/api` |
| `APP_URL` | `https://<nome-do-servico>.onrender.com` (precisa ser https) |
| `S3_ENDPOINT` | `https://<ref>.supabase.co/storage/v1/s3` |
| `S3_REGION` | a região do projeto (ex.: `sa-east-1`); o `render.yaml` traz `us-east-1` como padrão, corrija se for outra |
| `S3_BUCKET` | `orbitplay` |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | as chaves do passo 1.3 |
| `S3_PUBLIC_URL` | `https://<ref>.supabase.co/storage/v1/object/public/orbitplay` |
| `SMTP_URL` | ver abaixo |
| `MAIL_FROM` | ex.: `OrbitPlay <seuemail@gmail.com>` |

   `JWT_SECRET` o Render gera sozinho.
   **E-mail grátis (Gmail):** ative a verificação em duas etapas e crie uma *senha de app*; `SMTP_URL=smtps://seuemail%40gmail.com:senha-de-app@smtp.gmail.com:465` (o `@` do e-mail vira `%40`).
3. Deploy. Na subida a API aplica as migrações sozinha. Teste: `https://<servico>.onrender.com/api/health` deve devolver `{"status":"ok"}`.
4. **Ajuste o `PUBLIC_API_URL`/`APP_URL` se o Render atribuir outro nome** ao serviço, e faça *Manual Deploy*.

## 4. Dados de demonstração (opcional)

O seed é bloqueado em produção; rode-o do seu computador apontando para o banco remoto (PowerShell, dentro de `orbitplay-api`):

```powershell
$env:DATABASE_URL = "<a URI do passo 1.4>"
npx prisma migrate deploy
npm run db:seed
```

(Feche o terminal depois, para a variável não ficar na sessão.)

## 5. App Electron

Gere o app apontando para a API publicada (https):

```powershell
$env:VITE_API_URL = "https://<servico>.onrender.com/api"
npm run build
```

O app manda origem `null`, por isso o `render.yaml` já traz `ALLOW_NULL_ORIGIN=true` e `CORS_ORIGINS=null`.

## 6. Cuidados

- **Acordar:** a primeira abertura do dia demora. Para manter acordada, um pinger gratuito (UptimeRobot) em `/api/health` a cada 5 min cabe nas ~750 h/mês do Render para um serviço só. Sem isso, as rotinas em segundo plano (ciclo de vida de testes) só rodam com a API acordada.
- **Builds:** o plano gratuito do Supabase aceita 50 MB por arquivo e 1 GB no total (`BUILD_MAX_SIZE_MB=50`).
- **Pausa do Supabase:** projetos gratuitos pausam após ~7 dias sem atividade; com a API acordando e consultando o banco isso costuma não ocorrer, mas se pausar basta clicar em *Restore* no painel.
- **Pagamento:** continua simulado (sandbox); gateway real fica para depois.
- **Chaves:** se alguma chave (Resend, S3, banco) foi colada em chat ou commitada, gere outra.
