# Deploy gratuito: Render (API) + Supabase (banco e arquivos)

Tudo sem cartão. A API dorme após ~15 min sem uso (a primeira requisição depois leva 30–60 s); o banco e os arquivos não.
**Segredos (senhas, chaves) você digita só nos painéis dos serviços, nunca no chat nem no git.**

## 1. Supabase (banco + arquivos)

1. supabase.com → New project. Anote a **senha do banco** e a **região** (ela aparece em *Storage → S3*).
2. **Arquivos:** Storage → New bucket → nome `orbitplay` → marque **Public bucket**.
3. **Chaves S3:** Storage → **S3** (menu lateral, em *Configuration*). Ali aparecem o **Endpoint** e a **Region**. Em *Access keys* clique em **New access key** e guarde o `Access key ID` e o `Secret access key` (o secret só aparece uma vez).
4. **Banco:** botão **Connect** (topo) → aba **Direct** → em *Connection Method* escolha **Session pooler** → copie a URI e troque `[YOUR-DATABASE-PASSWORD]` pela senha. Acrescente `?sslmode=require`. Se a senha tiver `@ : / # ?`, troque pelo código `%40 %3A %2F %23 %3F`.
   Forma final: `postgresql://postgres.<ref>:<senha>@aws-<n>-<regiao>.pooler.supabase.com:5432/postgres?sslmode=require`
   (O host exato aparece na tela; o número depois de `aws-` varia por projeto. Use o Session pooler, não a conexão direta: a direta é só IPv6 e o Render free não alcança.)

## 2. Código no GitHub

O Render monta a imagem a partir do repositório (`Dockerfile`, `.dockerignore` e `render.yaml` na raiz; `.env` **não** entra, já está no `.gitignore`). O Blueprint pode apontar para uma branch (ex.: `deploy/render-supabase`).

## 3. Render (API)

1. render.com → New → **Blueprint** → escolha o repositório e a branch. Ele lê o `render.yaml` (plano free).
2. O Render **descarta** as variáveis `sync: false` que ficam em branco no formulário. Preencha todas, ou depois adicione as que faltarem em *Environment → Edit → Add variable*:

| Variável | Valor |
|---|---|
| `DATABASE_URL` | a URI do passo 1.4 |
| `PUBLIC_API_URL` | `https://<nome-do-servico>.onrender.com/api` |
| `APP_URL` | `https://<nome-do-servico>.onrender.com/api/open` (https; é a página que reabre o link de senha no app) |
| `S3_ENDPOINT` | `https://<ref>.storage.supabase.co/storage/v1/s3` (copie de *Storage → S3*) |
| `S3_BUCKET` | `orbitplay` |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | as chaves do passo 1.3 |
| `S3_PUBLIC_URL` | `https://<ref>.supabase.co/storage/v1/object/public/orbitplay` |

   `JWT_SECRET` o Render gera sozinho. `S3_REGION` vem como `us-east-1` no `render.yaml`: se a região do projeto for outra, corrija.
3. Deploy. Na subida a API aplica as migrações sozinha. Teste: `https://<servico>.onrender.com/api/health` deve devolver `{"status":"ok"}`.
4. **Se o Render atribuir outro nome** ao serviço, ajuste `PUBLIC_API_URL` e `APP_URL` e faça *Manual Deploy*.
5. O serviço é **Blueprint managed**: mudar uma variável que está no `render.yaml` direto no painel pode ser desfeito no próximo sync. Mude no arquivo também.

### E-mail (necessário para o cadastro)

O cadastro vale depois do **código de 6 dígitos enviado por e-mail** (`EMAIL_VERIFICATION=true`, o padrão do `render.yaml`), e o "esqueci minha senha" manda um link: os dois precisam de SMTP. Sem `SMTP_URL` a API não envia nada (só registra o erro no log) e ninguém consegue se cadastrar; para uma API sem e-mail, troque `EMAIL_VERIFICATION` para `false`.

Com Gmail: ative a verificação em duas etapas, crie uma *senha de app* em https://myaccount.google.com/apppasswords e adicione no Render:

- `SMTP_URL` = `smtps://seuemail%40gmail.com:SENHA-DE-APP@smtp.gmail.com:465` (o `@` do e-mail vira `%40`)
- `MAIL_FROM` = `OrbitPlay <seuemail@gmail.com>`

O link do e-mail de senha abre o app pelo protocolo `orbitplay://`: com o `APP_URL` apontando para `https://<api>/api/open`, o clique no e-mail abre a página da API, que reabre o link no OrbitPlay instalado.

## 4. Dados de demonstração (opcional)

O seed é bloqueado em produção; rode-o do seu computador apontando para o banco remoto. Dentro de `orbitplay-api`:

```powershell
.\scripts\seed-remoto.ps1
```

O script pede a `DATABASE_URL`, aplica as migrações, carrega o seed (**apaga o que houver no banco**) e limpa a variável no fim. Se o PowerShell bloquear scripts, rode antes `Set-ExecutionPolicy -Scope Process Bypass`. Contas criadas (senha `123456`): `player@orbitplay.com`, `studio@orbitplay.com`, `owner@orbitplay.com`. As builds de exemplo do seed não vão para o bucket: baixá-las dá "Arquivo não encontrado".

## 5. App Electron

Gere o instalador apontando para a API publicada (https) e para a origem do bucket (as capas e avatares vêm dele):

```powershell
$env:VITE_API_URL = "https://<servico>.onrender.com/api"
$env:VITE_IMAGENS_ORIGEM = "https://<ref>.supabase.co"
npm run build:win
```

O app empacotado roda em `app://orbitplay` e manda essa origem à API, por isso o `render.yaml` traz `CORS_ORIGINS=app://orbitplay,null`. O `null` e o `ALLOW_NULL_ORIGIN` só servem ao instalador antigo (que rodava em `file://`): depois que todos atualizarem, deixe `CORS_ORIGINS=app://orbitplay` e apague o `ALLOW_NULL_ORIGIN`.

## 6. Cuidados

- **Acordar:** a primeira abertura do dia demora. Para manter acordada, um pinger gratuito (UptimeRobot) em `/api/health` a cada 5 min cabe nas ~750 h/mês do Render para um serviço só. Sem isso, as rotinas em segundo plano (ciclo de vida de testes) só rodam com a API acordada.
- **Builds:** o plano gratuito do Supabase aceita 50 MB por arquivo e 1 GB no total (`BUILD_MAX_SIZE_MB=50`).
- **Pausa do Supabase:** projetos gratuitos pausam após ~7 dias sem atividade; com a API acordando e consultando o banco isso costuma não ocorrer, mas se pausar basta clicar em *Restore* no painel.
- **Pagamento:** continua simulado (sandbox); gateway real fica para depois.
- **Chaves:** se alguma chave (senha do banco, S3, Resend) foi colada em chat, terminal ou commitada, gere outra. Trocando a senha do banco, atualize a `DATABASE_URL` no Render.
