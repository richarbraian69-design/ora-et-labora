# Ora et Labora — como colocar no ar para a equipe

Esta pasta é a versão de servidor do Ora et Labora. No servidor:

- cada pessoa entra com o próprio nome e uma senha;
- missões, reuniões, clientes, anexos e a cidade são os mesmos para todo mundo;
- a **Minha área** de cada um (missões pessoais, hábitos, revisão semanal, exame do dia e intenções) só aparece para o dono. O servidor nem envia esses dados para os outros;
- o resumo diário chega no WhatsApp de cada pessoa, no horário que ela escolher.

Não precisa de banco de dados. Tudo fica num arquivo (`ora.json`) e numa pasta de anexos, dentro de um disco do servidor. Uma cópia de segurança é feita todo dia e as últimas 14 ficam guardadas.

---

## Passo a passo (Railway + GitHub)

O Railway é um serviço que roda o Ora et Labora na internet. O plano Hobby custa **US$ 5 por mês**, valor que já inclui US$ 5 de uso. Para uma equipe de 3 pessoas, esse uso costuma bastar. Contas novas ganham US$ 5 de teste.

### 1. Suba esta pasta para o GitHub

1. Crie uma conta em <https://github.com> (se ainda não tiver).
2. Clique em **New repository**, dê o nome `ora-et-labora`, marque **Private** e clique em **Create repository**.
3. Na página do repositório, clique em **uploading an existing file**.
4. Arraste **o conteúdo** desta pasta: `servidor.js`, `package.json`, `.gitignore`, `LEIA-ME.md` e a pasta `publico`. A pasta `node_modules` não vai, e o pacote já veio sem ela.
5. Clique em **Commit changes**.

### 2. Crie o projeto no Railway

1. Entre em <https://railway.com> com a sua conta do GitHub.
2. Clique em **New Project → Deploy from GitHub repo** e escolha `ora-et-labora`.
3. O Railway reconhece sozinho que é Node.js e começa a instalar.

### 3. Crie o disco onde ficam os dados (obrigatório)

Sem disco, os dados se perdem a cada atualização.

1. No projeto, clique com o botão direito no fundo da tela (ou aperte `Ctrl+K`) e escolha **Volume**.
2. Ligue o volume ao serviço `ora-et-labora`.
3. Em **Mount path**, escreva `/data`.

O servidor encontra o disco sozinho. Não precisa configurar mais nada.

### 4. Gere o endereço

1. Clique no serviço e vá em **Settings → Networking → Generate Domain**.
2. Vai aparecer algo como `ora-et-labora-production.up.railway.app`. Esse é o endereço da equipe.
3. Se quiser um endereço próprio, como `missoes.agenciacrown.com.br`, use **Custom Domain** no mesmo lugar e siga as instruções de DNS que o Railway mostrar.

### 5. Primeiro acesso

1. Abra o endereço. Na primeira vez, ele pede para **criar a conta do administrador**: use seu nome e uma senha.
2. Vá em **Ajustes → Equipe** e adicione cada colaborador com um nome e uma senha inicial.
3. Mande para cada um o endereço, o nome e a senha. Cada pessoa troca a própria senha em **Ajustes → Sua conta**.

### 6. Resumo diário no WhatsApp

O servidor precisa de um número de WhatsApp que envia as mensagens. Use um número da agência, não o seu pessoal. Escolha **uma** das opções abaixo.

**Opção A — Z-API (mais simples, pago)**

1. Crie conta em <https://www.z-api.io>. Custa cerca de R$ 99,99 por mês por número, com 2 dias grátis para testar.
2. Crie uma instância e leia o QR Code com o WhatsApp do número da agência.
3. No painel da Z-API, copie o **ID da instância**, o **Token** e o **Client-Token**. O Client-Token fica em Segurança.
4. No Railway, abra o serviço, vá em **Variables** e adicione:

| Variável | Valor |
|---|---|
| `ZAPI_INSTANCIA` | ID da instância |
| `ZAPI_TOKEN` | Token da instância |
| `ZAPI_CLIENT_TOKEN` | Client-Token da conta |

**Opção B — Evolution API (gratuita, mais técnica)**

Se você já tem uma Evolution API (versão 2) rodando, adicione estas variáveis:

| Variável | Valor |
|---|---|
| `EVOLUTION_URL` | endereço da sua Evolution, ex.: `https://evo.suaagencia.com` |
| `EVOLUTION_INSTANCIA` | nome da instância |
| `EVOLUTION_CHAVE` | a apikey |

Depois de salvar as variáveis, o Railway reinicia sozinho. Então cada pessoa:

1. abre **Minha área → Resumo diário no WhatsApp**;
2. informa o número com DDD, escolhe o horário e marca a caixinha;
3. clica em **Enviar teste** para conferir.

A mensagem traz as reuniões do dia, as missões de hoje, as atrasadas, o que espera aprovação, os ajustes pedidos, as missões pessoais e os hábitos. Cada pessoa recebe só as dela.

> As duas opções conectam um WhatsApp comum, pelo mesmo caminho do WhatsApp Web, e não pela API oficial da Meta. Para 3 pessoas recebendo 1 mensagem por dia o risco é baixo, mas use um número da agência.

---

## Variáveis opcionais

| Variável | Para quê | Padrão |
|---|---|---|
| `FUSO` | fuso horário do resumo diário | `America/Sao_Paulo` |
| `APP_URL` | endereço que aparece no fim do resumo | o domínio gerado pelo Railway |
| `ORA_DADOS` | pasta dos dados, se não usar volume do Railway | `./dados` |

## Como atualizar depois

Quando houver uma versão nova do Ora et Labora:

1. abra o repositório no GitHub;
2. entre na pasta `publico`, clique em `index.html` e depois no lápis (ou em **Add file → Upload files**);
3. troque o arquivo e faça o commit.

O Railway publica a nova versão sozinho em um ou dois minutos, e os dados continuam no disco.

## Os dados sumiram depois de uma atualização?

Abra `https://SEU-ENDERECO/diagnostico`. A primeira linha diz se os dados estão num disco que sobrevive às atualizações e, se não estiverem, mostra o motivo. Quando o servidor está sem disco, a tela de entrada também mostra um aviso vermelho.

## Cópias de segurança

- Toda madrugada fica uma cópia em `/data/backups/ora-AAAA-MM-DD.json`, e as últimas 14 são guardadas.
- Para baixar uma cópia, use a aba **Volume** do serviço no Railway.

## Rodar no próprio computador (opcional)

Precisa do Node.js 20 ou mais novo. Na pasta, rode:

```
npm install
npm start
```

Depois abra <http://localhost:3000>.

## Google Drive na versão de servidor

A aba **Drive** tem três telas:

- **Início:** as missões com arquivos, a busca e uma pasta para cada cliente.
- **Pasta:** ver fotos e vídeos sem baixar, baixar um, alguns ou tudo (`.zip`), enviar (botão ou arrastando), criar pasta, documento e planilha.
- **Missão** (botão **Arquivos e entrega**, ou o endereço `/#drive/m/ID`): de um lado o material (links do Drive e anexos da missão), do outro a entrega. O que a pessoa envia ali vai para `[pasta do cliente] / Entregas / [data · missão]` e já entra preenchido no pedido de aprovação.

Link de pasta ou arquivo do Drive clicado numa missão abre aqui dentro. Documento e planilha seguem abrindo no Google. Com ⌘ ou Ctrl, tudo abre no Google.

**Quem vê o quê.** Uma conta Google só (a do administrador) fica ligada ao servidor. O administrador vê tudo. Os outros veem a pasta do Ora, as pastas dos clientes e o que um administrador pôs numa missão da equipe; tirou o link da missão, fecha. Link posto por quem não é administrador não abre nada novo. Para trocar a pasta de um cliente: abra o cliente, "…", **Trocar a pasta deste cliente**.

**Envio.** Vai em pedaços de 8 MB, que o servidor repassa ao Google sem guardar. Se a internet cair, continua de onde parou. Limite de 20 GB por arquivo. O `.zip` tem até 2 GB; acima disso o download vem em partes.

Para ligar:

1. No [Google Cloud Console](https://console.cloud.google.com/), crie um projeto e ative a **Google Drive API**.
2. Em **Tela de consentimento OAuth** (ou "Google Auth Platform"), escolha **Externo**, preencha o nome do app e o seu e-mail e depois clique em **Publicar app** (em modo de teste a conexão cai a cada 7 dias). O Google vai avisar que o app não foi verificado: na hora de conectar, clique em **Avançado** e continue.
3. Em **Credenciais**, crie um **ID do cliente OAuth** do tipo **Aplicativo da Web**. Em "URIs de redirecionamento autorizados", coloque o endereço que a aba Drive mostra (é o endereço do Ora seguido de `/api/drive/retorno`).
4. No Railway, em **Variables**, crie `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` com os valores gerados.
5. Abra a aba **Drive** como administrador e clique em **Conectar Google Drive**.

O acesso fica guardado no volume, criptografado com o `GOOGLE_CLIENT_SECRET`. Para desfazer, use **Desconectar** na aba Drive.

## Avisos no aparelho (Web Push)

Dois avisos: uma entrega esperando a sua aprovação e ajustes pedidos numa missão sua. Vêm desligados: cada pessoa liga no próprio aparelho, em **Ajustes › Avisos**. No iPhone, só com o app na tela de início (iOS 16.4 ou mais novo).

- Por enquanto só o dono (primeiro administrador) vê a seção. Para liberar à equipe, troque a condição de `avisosLiberados`, no `servidor.js`.
- Das 21h às 5h e no domingo inteiro (fuso da variável `FUSO`) nada toca; o que chegar nesse tempo sai num aviso só, com o que ainda estiver pendente.
- As chaves de envio são criadas sozinhas na primeira vez, em `avisos-chaves.json`, na pasta dos dados; os aparelhos e a fila do silêncio ficam em `avisos.json`. Não apague o arquivo das chaves: cada pessoa teria de ligar de novo. Sem volume, os avisos ficam desligados.
- Opcional: `VAPID_PUBLICA` e `VAPID_PRIVADA` (mandam sobre o arquivo) e `VAPID_ASSUNTO` (`mailto:` ou endereço https; o padrão é o endereço do app).
- O `sw.js` só mostra o aviso e o número no ícone. Ele não guarda páginas: a atualização do app chega como antes.

## Porta do JARVIS (assistente do Mac)

O JARVIS lê e cuida das missões direto pelo servidor, sem abrir a tela, nas rotas `/api/jarvis/...`.

- A chave fica só no `.env` do JARVIS, como `ORA_TOKEN`. No Railway vai apenas a impressão digital dela, na variável `JARVIS_TOKEN_SHA256` (SHA-256 em hex; no Mac: `printf %s "CHAVE" | shasum -a 256`). Sem a variável, as rotas não existem.
- O JARVIS age em nome do administrador. Para usar outra pessoa, crie `JARVIS_USUARIO` com o nome dela.
- Ele pode ler missões e reuniões; criar e editar missões e comentar; criar, remarcar e marcar como feita uma reunião da agenda; concluir e reabrir missão (com o mesmo fluxo da tela: aprovação, subtarefas e a próxima repetição); pedir ajustes numa entrega; criar, editar e marcar subtarefas; pôr ou tirar a repetição de missões e reuniões (os mesmos valores da tela). Reunião que se repete: a porta cria a próxima vez como a tela faz ao abrir (mesmo id, não duplica), lista as próximas como "previstas", e remarcar a data de uma vez muda só aquela vez (com `toda_serie` muda a série). Desde 13/12/2026 também faz o resto da tela: apagar missão e reunião (`DELETE /missoes/:id`, `DELETE /reunioes/:id`); levar missão para a Minha área e de volta (`privada`, `area`; `GET /missoes?privadas=1&area=`); hábitos (`GET/POST /habitos`, `PATCH/DELETE /habitos/:id`, `POST /habitos/:id/registro` com `completo`, `minimo` ou `desfazer`); rotina da semana (`GET/PUT /rotina`, o mesmo texto da tela); áreas da vida (`PUT /areas`); revisão da semana (`GET/POST /revisao`); e anexos de missão (`GET /missoes/:id/anexos`, `POST /missoes/:id/anexos` para link, `POST /missoes/:id/anexos/arquivo` para arquivo cru até 50 MB, `POST /missoes/:id/anexos/pasta` para uma pasta do Drive pelo caminho, `DELETE /missoes/:id/anexos/:aid`). Quem decide quando apagar é o JARVIS: só com a palavra-código do Richar ou quando ele pede aquele item.
- Tudo o que ele faz fica no histórico da missão com "(pelo JARVIS)".
- Para desligar, apague a variável `JARVIS_TOKEN_SHA256`. Para trocar a chave, mude o `ORA_TOKEN` e a impressão digital.

## Esqueci a senha do administrador

No Railway, crie a variável `ORA_SENHA_TEMPORARIA` com uma senha provisória. Quando o servidor reiniciar, o administrador entra com ela. O app pede uma senha nova logo depois de entrar (a temporária vale 48 horas). No fim, apague a variável. Cada valor só é aplicado uma vez.

Para outra pessoa da equipe: **Ajustes → Equipe → Mais opções → Criar senha temporária**.
