'use strict';
/*
 * Ora et Labora — servidor da equipe.
 * Guarda tudo num arquivo JSON (sem banco externo), cuida do login de cada pessoa,
 * esconde a área privada de quem não é o dono, guarda os anexos e manda o resumo diário no WhatsApp.
 */
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORTA = process.env.PORT || 3000;
function discoEm(p) { try { return fs.statSync(p).isDirectory() && fs.statSync(p).dev !== fs.statSync(__dirname).dev; } catch (e) { return false; } }
const DADOS = path.resolve(process.env.ORA_DADOS || process.env.RAILWAY_VOLUME_MOUNT_PATH || (discoEm('/data') ? '/data' : path.join(__dirname, 'dados')));
const ARQ = path.join(DADOS, 'ora.json');
const ANEXOS = path.join(DADOS, 'anexos');
const BACKUPS = path.join(DADOS, 'backups');
const FUSO = process.env.FUSO || 'America/Sao_Paulo';
const APP_URL = (process.env.APP_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : '')).replace(/\/$/, '');
const COLS = new Set(['missoes', 'reunioes', 'tags', 'criativos', 'habitos', 'registros', 'revisoes', 'exames', 'oferecimentos', 'modelos', 'dras', 'copies', 'meta', 'prefs']);
const SEMPRE_PRIVADAS = new Set(['habitos', 'registros', 'revisoes', 'exames', 'oferecimentos', 'prefs']);
const DIAS_SESSAO = 60;

/* ---------- Armazenamento ---------- */
fs.mkdirSync(ANEXOS, { recursive: true });
fs.mkdirSync(BACKUPS, { recursive: true });
let db = { usuarios: [], sessoes: {}, itens: {}, anexos: {}, seq: 0, enviados: {} };
if (fs.existsSync(ARQ)) {
  try { db = Object.assign(db, JSON.parse(fs.readFileSync(ARQ, 'utf8'))); }
  catch (e) { console.error('Não consegui ler ' + ARQ + '. Corrija ou restaure um backup da pasta backups/. Nada foi apagado.', e.message); process.exit(1); }
}
let timerGravar = null;
function gravar() { clearTimeout(timerGravar); timerGravar = setTimeout(gravarAgora, 300); }
let ultimoErroGravar = '', ultimaGravacao = 0;
function gravarAgora() {
  timerGravar = null;
  if (!db.criadoEm) db.criadoEm = new Date().toISOString();
  try {
    const tmp = ARQ + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, ARQ);
    ultimaGravacao = Date.now(); ultimoErroGravar = '';
  } catch (e) { ultimoErroGravar = e.message; console.error('[dados] NÃO consegui gravar em ' + ARQ + ': ' + e.message); }
}

/* ---------- Disco: os dados sobrevivem a uma atualização? ---------- */
const NO_RAILWAY = !!(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_SERVICE_ID);
const ORIGEM_DADOS = process.env.ORA_DADOS ? 'variável ORA_DADOS' : process.env.RAILWAY_VOLUME_MOUNT_PATH ? 'volume do Railway' : DADOS === '/data' ? 'disco encontrado em /data' : 'pasta padrão do app (apagada a cada atualização)';
function discoSeparado() { try { return fs.statSync(DADOS).dev !== fs.statSync(__dirname).dev; } catch (e) { return false; } }
function dadosPersistentes() {
  if (!NO_RAILWAY) return true;
  const vol = process.env.RAILWAY_VOLUME_MOUNT_PATH || (DADOS === '/data' ? '/data' : '');
  return !!vol && (DADOS === path.resolve(vol) || DADOS.startsWith(path.resolve(vol) + path.sep)) && discoSeparado();
}
const INICIADO = new Date();
function encerrar() { if (timerGravar) gravarAgora(); process.exit(0); }
process.on('SIGTERM', encerrar);
process.on('SIGINT', encerrar);

function backupDiario() {
  const { data } = agoraNoFuso();
  const alvo = path.join(BACKUPS, 'ora-' + data + '.json');
  if (!fs.existsSync(alvo) && db.usuarios.length) {
    if (timerGravar) gravarAgora();
    if (fs.existsSync(ARQ)) fs.copyFileSync(ARQ, alvo);
    const antigos = fs.readdirSync(BACKUPS).filter(f => /^ora-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    antigos.slice(0, Math.max(0, antigos.length - 14)).forEach(f => fs.unlinkSync(path.join(BACKUPS, f)));
  }
}

/* ---------- Utilidades ---------- */
function agoraNoFuso() {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const g = t => (p.find(x => x.type === t) || {}).value;
  return { data: g('year') + '-' + g('month') + '-' + g('day'), hora: g('hour') + ':' + g('minute') };
}
function id(prefixo) { return prefixo + crypto.randomBytes(9).toString('base64url'); }
function normNome(n) { return String(n || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }
function hashSenha(senha) { const sal = crypto.randomBytes(16).toString('hex'); return sal + ':' + crypto.scryptSync(String(senha), sal, 64).toString('hex'); }
function senhaConfere(senha, guardado) {
  const [sal, h] = String(guardado || '').split(':'); if (!sal || !h) return false;
  const x = crypto.scryptSync(String(senha), sal, 64), y = Buffer.from(h, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function cookies(req) {
  const o = {}; (req.headers.cookie || '').split(';').forEach(c => { const i = c.indexOf('='); if (i > 0) o[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim()); });
  return o;
}
function perfil(u) { return { id: u.id, nome: u.nome, admin: !!u.admin, whatsapp: u.whatsapp || '', resumoHora: u.resumoHora || '07:30', resumoAtivo: !!u.resumoAtivo, avisos: avisosLiberados(u) }; }
function equipePublica() { return db.usuarios.map(u => ({ id: u.id, nome: u.nome, admin: !!u.admin })); }
function validarNome(n) { n = String(n || '').trim(); if (n.length < 1 || n.length > 40) throw new Erro('O nome precisa ter entre 1 e 40 letras.'); return n; }
/* Senha temporária: o administrador gera, vale 48 horas e só serve para entrar e criar uma nova */
const HORAS_TEMPORARIA = 48, LETRAS_SENHA = 'abcdefghjkmnpqrstuvwxyz23456789';
function senhaSorteada() { const g = () => Array.from({ length: 4 }, () => LETRAS_SENHA[crypto.randomInt(LETRAS_SENHA.length)]).join(''); return 'ora-' + g() + '-' + g(); }
function porSenha(u, senha, temporaria) {
  u.senha = hashSenha(validarSenha(senha));
  if (temporaria) { u.trocarSenha = true; u.senhaAte = Date.now() + HORAS_TEMPORARIA * 3600e3; } else { delete u.trocarSenha; delete u.senhaAte; }
}
function validarSenha(s) { s = String(s || ''); if (s.length < 4 || s.length > 100) throw new Erro('A senha precisa ter pelo menos 4 caracteres.'); return s; }
/* Avisos no aparelho: nesta fase, só o dono (primeiro administrador). Para liberar à equipe inteira, troque por `return true;`. */
function avisosLiberados(u) { const dono = db.usuarios.find(x => x.admin); return !!dono && dono.id === u.id; }
class Erro extends Error { constructor(m, status) { super(m); this.status = status || 400; } }

function abrirSessao(req, res, u) {
  const t = crypto.randomBytes(32).toString('hex');
  db.sessoes[t] = { uid: u.id, criada: Date.now() }; gravar();
  res.set('Set-Cookie', 'ora_sessao=' + t + '; HttpOnly; Path=/; Max-Age=' + (DIAS_SESSAO * 86400) + '; SameSite=Lax' + (req.secure ? '; Secure' : ''));
}
function usuarioDe(req) {
  const t = cookies(req).ora_sessao, s = t && db.sessoes[t];
  if (!s) return null;
  if (Date.now() - s.criada > DIAS_SESSAO * 864e5) { delete db.sessoes[t]; gravar(); return null; }
  return db.usuarios.find(u => u.id === s.uid) || null;
}

/* ---------- Avisos no aparelho (avisos.js) ----------
 * ORA_TESTE_AVISOS só vale fora do Railway: aceita um serviço de push falso em 127.0.0.1 e um relógio de mentira. */
const TESTE_AVISOS = !NO_RAILWAY && process.env.ORA_TESTE_AVISOS === '1';
const avisos = require('./avisos')({
  pasta: DADOS, persistente: dadosPersistentes, db: () => db, liberado: avisosLiberados, teste: TESTE_AVISOS,
  assunto: process.env.VAPID_ASSUNTO || (/^https:/.test(APP_URL) ? APP_URL : 'mailto:avisos@example.com'),
  relogio: () => { if (TESTE_AVISOS && process.env.ORA_TESTE_RELOGIO) { try { return JSON.parse(fs.readFileSync(process.env.ORA_TESTE_RELOGIO, 'utf8')); } catch (e) {} } return agoraNoFuso(); }
});
function sessaoHash(req) { const t = cookies(req).ora_sessao; return t ? crypto.createHash('sha256').update(t).digest('hex') : ''; }

/* ---------- Aplicação ---------- */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); res.set('Referrer-Policy', 'same-origin'); res.set('X-Frame-Options', 'SAMEORIGIN'); next(); });

const ICONE = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#1c1c1a"/><path d="M16 5v22M9 12h14" stroke="#fafaf8" stroke-width="3" stroke-linecap="round"/></svg>');
function pagina() {
  const corpo = fs.readFileSync(path.join(__dirname, 'publico', 'index.html'), 'utf8');
  const icones = fs.existsSync(path.join(__dirname, 'publico', 'icones', 'apple-touch-icon.png'))
    ? '<link rel="icon" type="image/png" sizes="32x32" href="/icones/favicon-32.png?v=2"><link rel="icon" type="image/png" sizes="64x64" href="/icones/favicon-64.png?v=2"><link rel="apple-touch-icon" sizes="180x180" href="/icones/apple-touch-icon.png?v=2"><link rel="manifest" href="/manifest.webmanifest?v=2"><meta name="theme-color" content="#14110D"><meta name="apple-mobile-web-app-title" content="Ora et Labora"><meta name="application-name" content="Ora et Labora"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">'
    : '<link rel="icon" href="' + ICONE + '">';
  return '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + icones + '<script>window.ORA_SERVIDOR=true</script>' + corpo + '</html>';
}
const MANIFESTO = JSON.stringify({
  name: 'Ora et Labora', short_name: 'Ora et Labora', start_url: '/', scope: '/', display: 'standalone',
  background_color: '#14110D', theme_color: '#14110D', lang: 'pt-BR',
  icons: [
    { src: '/icones/icone-192.png?v=2', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icones/icone-512.png?v=2', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icones/icone-192-maskable.png?v=2', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
    { src: '/icones/icone-512-maskable.png?v=2', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
  ]
});
app.get('/manifest.webmanifest', (req, res) => { res.set('Cache-Control', 'public, max-age=86400'); res.type('application/manifest+json').send(MANIFESTO); });
app.use('/icones', express.static(path.join(__dirname, 'publico', 'icones'), { maxAge: '7d', index: false, fallthrough: false }));
app.get(['/favicon.ico', '/apple-touch-icon.png', '/apple-touch-icon-precomposed.png'], (req, res) => {
  res.set('Cache-Control', 'public, max-age=604800');
  res.sendFile(path.join(__dirname, 'publico', 'icones', req.path === '/favicon.ico' ? 'favicon-64.png' : 'apple-touch-icon.png'));
});
const PAGINA = pagina();
app.get('/', (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('html').send(PAGINA); });
/* Visual Apple (dez/2026): o sistema de design e a camada do Ora, ao lado da página */
app.get(['/apple.css', '/ora-apple.css'], (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('css').sendFile(path.join(__dirname, 'publico', req.path.slice(1))); });
/* Kit de movimento (22/12/2026): movimento.css e movimento.js do sistema Apple, ao lado da página */
app.get('/movimento.css', (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('css').sendFile(path.join(__dirname, 'publico', req.path.slice(1))); });
app.get('/movimento.js', (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('js').sendFile(path.join(__dirname, 'publico', req.path.slice(1))); });
/* Service worker: só para os avisos (não guarda página nenhuma). Sem cache, para trocar de versão na hora */
app.get('/sw.js', (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('js').sendFile(path.join(__dirname, 'publico', 'sw.js')); });
app.get('/saude', (req, res) => res.type('text').send('ok'));
/* ---------- Páginas públicas exigidas pelo Google (tela de consentimento) ---------- */
function paginaSimples(titulo, corpo) {
  const contato = process.env.ORA_CONTATO ? '<p>Contato: <a href="mailto:' + encodeURIComponent(process.env.ORA_CONTATO).replace(/%40/g, '@') + '">' + String(process.env.ORA_CONTATO).replace(/[<>&"]/g, '') + '</a></p>' : '<p>Contato: pelo e-mail de suporte mostrado na tela de permissão do Google.</p>';
  return '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + titulo + ' · Ora et Labora</title>' +
    '<style>body{margin:0;background:#000;color:#F5F5F7;font:16px/1.65 -apple-system,BlinkMacSystemFont,"Inter",system-ui,sans-serif}main{max-width:720px;margin:0 auto;padding:48px 20px 64px}h1{font-size:28px;margin:0 0 6px;letter-spacing:-.01em}h2{font-size:18px;margin:32px 0 6px}p,li{color:#C7C7CC}a{color:#FFB340}small{color:#8E8E93}</style></head><body><main>' +
    '<h1>' + titulo + '</h1><small>Ora et Labora · gerenciador de missões de uso interno da Agência Crown · atualizado em 15 de dezembro de 2026</small>' + corpo + contato + '</main></body></html>';
}
app.get('/privacidade', (req, res) => { res.set('Cache-Control', 'public, max-age=3600'); res.type('html').send(paginaSimples('Política de Privacidade',
  '<h2>Quem usa</h2><p>O Ora et Labora é uma ferramenta interna, usada apenas pela equipe da agência, com login e senha. Não é aberta ao público.</p>' +
  '<h2>Dados do Google Drive</h2><p>Quando o administrador conecta a conta Google, o Ora usa o acesso ao Google Drive somente para mostrar dentro do próprio app as pastas e arquivos da equipe e dos clientes, gerar a pré-visualização, baixar arquivos (inclusive convertidos em PDF, Word, Excel e outros formatos), criar documentos e planilhas, enviar arquivos para as pastas e anexar links de arquivos às missões.</p>' +
  '<ul><li>O conteúdo dos arquivos não é copiado nem guardado no servidor do Ora: ele passa direto do Google para quem pediu.</li><li>O Ora guarda apenas o token de acesso, criptografado, e os identificadores das pastas ligadas a cada cliente.</li><li>Os dados do Google não são vendidos, não são compartilhados com terceiros, não são usados para publicidade e não são usados para treinar modelos de inteligência artificial.</li><li>Quem não é administrador só vê a pasta do Ora e as pastas ligadas aos clientes.</li></ul>' +
  '<p>O uso das informações recebidas das APIs do Google segue a <a href="https://developers.google.com/terms/api-services-user-data-policy">Política de Dados do Usuário dos Serviços de API do Google</a>, incluindo os requisitos de Uso Limitado.</p>' +
  '<h2>Como desfazer</h2><p>O administrador pode desconectar o Google Drive a qualquer momento na aba Drive do Ora, o que apaga o token. O acesso também pode ser removido em <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>.</p>')); });
app.get('/termos', (req, res) => { res.set('Cache-Control', 'public, max-age=3600'); res.type('html').send(paginaSimples('Termos de Uso',
  '<h2>Uso</h2><p>O Ora et Labora é uma ferramenta interna de organização de tarefas da agência. O acesso é restrito a pessoas cadastradas pelo administrador.</p>' +
  '<h2>Google Drive</h2><p>A integração com o Google Drive serve apenas para organizar, ver, baixar, criar e enviar arquivos de trabalho da equipe. Os arquivos continuam no Google Drive, sob as regras e permissões do Google.</p>' +
  '<h2>Responsabilidade</h2><p>A ferramenta é oferecida como está, para uso da equipe. Dúvidas ou pedidos de remoção de dados podem ser feitos pelo contato abaixo.</p><p><a href="/privacidade">Política de Privacidade</a></p>')); });

app.get('/diagnostico', (req, res) => {
  let arq = 'ainda não existe';
  try { const st = fs.statSync(ARQ); arq = (st.size / 1024).toFixed(1) + ' KB, gravado em ' + st.mtime.toISOString(); } catch (e) {}
  let teste = 'ok';
  try { const t = path.join(DADOS, '.teste-escrita'); fs.writeFileSync(t, String(Date.now())); fs.unlinkSync(t); } catch (e) { teste = 'FALHOU: ' + e.message; }
  let backups = [];
  try { backups = fs.readdirSync(BACKUPS).filter(f => f.endsWith('.json')).sort(); } catch (e) {}
  const ok = dadosPersistentes() && teste === 'ok' && !ultimoErroGravar;
  res.set('Cache-Control', 'no-store').type('text').send([
    'Ora et Labora · diagnóstico dos dados',
    '',
    ok ? 'RESULTADO: OK — os dados ficam no disco e sobrevivem às atualizações.' : 'RESULTADO: PROBLEMA — veja as linhas abaixo.',
    '',
    'Pasta dos dados ........ ' + DADOS,
    'De onde veio ........... ' + ORIGEM_DADOS,
    'Volume do Railway ...... ' + (process.env.RAILWAY_VOLUME_MOUNT_PATH ? process.env.RAILWAY_VOLUME_MOUNT_PATH + (process.env.RAILWAY_VOLUME_NAME ? ' (' + process.env.RAILWAY_VOLUME_NAME + ')' : '') : (NO_RAILWAY ? 'NENHUM ligado a este serviço' : 'não está no Railway')),
    'Disco separado do app .. ' + (discoSeparado() ? 'sim' : 'NÃO'),
    'Teste de escrita ....... ' + teste,
    'Última gravação ........ ' + (ultimoErroGravar ? 'ERRO: ' + ultimoErroGravar : ultimaGravacao ? new Date(ultimaGravacao).toISOString() : 'nenhuma desde que o servidor ligou'),
    'Arquivo ora.json ....... ' + arq,
    'Dados criados em ....... ' + (db.criadoEm || '—'),
    'Contas cadastradas ..... ' + db.usuarios.length,
    'Itens guardados ........ ' + Object.keys(db.itens || {}).length,
    'Cópias de segurança .... ' + (backups.length ? backups.length + ' (última: ' + backups[backups.length - 1] + ')' : 'nenhuma ainda'),
    'Servidor ligado em ..... ' + INICIADO.toISOString(),
    '',
    'Se "Dados criados em" for anterior a "Servidor ligado em", os dados sobreviveram à última atualização.'
  ].join('\n'));
});

/* Proteção simples contra requisições de outros sites: toda chamada que altera algo precisa do cabeçalho X-Ora. */
app.use('/api', (req, res, next) => { if (req.method !== 'GET' && req.get('X-Ora') !== '1') return res.status(403).json({ erro: 'Requisição recusada.' }); next(); });
function exigir(req, res, next) { const u = usuarioDe(req); if (!u) return res.status(401).json({ erro: 'Sua sessão terminou. Entre de novo.' }); if (u.trocarSenha && !(req.method === 'PATCH' && req.path === '/api/eu')) return res.status(401).json({ erro: 'Entre com a senha temporária e crie a sua senha.' }); req.u = u; next(); }
function exigirAdmin(req, res, next) { if (!req.u.admin) return res.status(403).json({ erro: 'Só o administrador pode fazer isso.' }); next(); }
const rota = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(e => { if (!(e instanceof Erro)) console.error(e); res.status(e.status || 500).json({ erro: e instanceof Erro ? e.message : 'Erro no servidor.' }); });

/* Anexos (antes do leitor de JSON, para aceitar qualquer tipo de arquivo) */
const SEGUROS = /^(image\/(png|jpe?g|gif|webp|avif)|video\/|audio\/|text\/plain|application\/pdf$)/;
app.post('/api/anexos', exigir, express.raw({ type: () => true, limit: '50mb' }), rota((req, res) => {
  if (!req.body || !req.body.length) throw new Erro('Arquivo vazio.');
  const aid = id('a'), nome = (() => { try { return decodeURIComponent(req.get('X-Nome') || '') || 'arquivo'; } catch (e) { return 'arquivo'; } })().slice(0, 200);
  fs.writeFileSync(path.join(ANEXOS, aid), req.body);
  db.anexos[aid] = { nome, tipo: String(req.get('Content-Type') || 'application/octet-stream').slice(0, 100), tam: req.body.length, dono: req.u.id, em: new Date().toISOString() };
  gravar(); res.json({ id: aid });
}));
app.get('/api/anexos/:id', exigir, rota((req, res) => {
  const a = /^a[\w-]+$/.test(req.params.id) && db.anexos[req.params.id];
  if (!a) throw new Erro('Anexo não encontrado.', 404);
  const inline = !req.query.baixar && SEGUROS.test(a.tipo);
  res.set('Content-Type', inline ? a.tipo : 'application/octet-stream');
  res.set('Content-Disposition', (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(a.nome));
  if (a.tipo !== 'application/pdf') res.set('Content-Security-Policy', 'sandbox; default-src \'none\'; img-src \'self\'; media-src \'self\'');
  res.set('Cache-Control', 'private, max-age=86400');
  res.sendFile(path.join(ANEXOS, req.params.id));
}));
app.post('/api/jarvis/missoes/:id/anexos/arquivo', exigirJarvis, express.raw({ type: () => true, limit: '50mb' }), rota((req, res) => anexoArquivoJarvis(req, res)));
app.delete('/api/anexos/:id', exigir, rota((req, res) => {
  const aid = req.params.id;
  if (/^a[\w-]+$/.test(aid) && db.anexos[aid]) { try { fs.unlinkSync(path.join(ANEXOS, aid)); } catch (e) {} delete db.anexos[aid]; gravar(); }
  res.json({ ok: true });
}));

/* Drive: enviar arquivo (antes do leitor de JSON; o tipo real vem em X-Tipo) */
app.post('/api/drive/enviar', exigir, express.raw({ type: () => true, limit: '100mb' }), rota(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Erro('Arquivo vazio.');
  const pasta = req.query.pasta ? drvIdOk(req.query.pasta) : req.query.cliente ? await drvPastaCliente(String(req.query.cliente), req.u) : await drvRaiz();
  if (req.query.pasta) await drvDentro(pasta, req.u);
  const nome = (() => { try { return decodeURIComponent(req.get('X-Nome') || '') || 'arquivo'; } catch (e) { return 'arquivo'; } })().slice(0, 200);
  const tipo = /^[\w.+-]+\/[\w.+-]+$/.test(req.get('X-Tipo') || '') ? req.get('X-Tipo') : 'application/octet-stream';
  const lim = 'ora' + crypto.randomBytes(12).toString('hex');
  const corpo = Buffer.concat([
    Buffer.from('--' + lim + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify({ name: nome, parents: [pasta] }) + '\r\n--' + lim + '\r\nContent-Type: ' + tipo + '\r\n\r\n'),
    req.body, Buffer.from('\r\n--' + lim + '--')
  ]);
  const f = await drv('/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=' + encodeURIComponent(DRV_CAMPOS), { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + lim }, body: corpo });
  res.json({ arquivo: drvResumo(f) });
}));

/* ---------- Reuniões gravadas: áudio em partes de ~5 min, transcritas no Groq ---------- */
const GRAVACOES = path.join(DADOS, 'gravacoes');
fs.mkdirSync(GRAVACOES, { recursive: true });
const gravacoes = new Map(); // id -> { dono, reuniao, partes: [{n, texto, erro, arq}], pendentes: Set }
function arqGravacao(gid) { return path.join(GRAVACOES, gid + '.json'); }
function salvarGravacao(gid, g) { try { fs.writeFileSync(arqGravacao(gid), JSON.stringify({ dono: g.dono, reuniao: g.reuniao, em: g.em, partes: g.partes })); } catch (e) {} }
function acharGravacao(gid, u) {
  if (!/^g[\w-]+$/.test(gid)) throw new Erro('Gravação não encontrada.', 404);
  let g = gravacoes.get(gid);
  if (!g && fs.existsSync(arqGravacao(gid))) { try { g = JSON.parse(fs.readFileSync(arqGravacao(gid), 'utf8')); g.pendentes = new Map(); gravacoes.set(gid, g); } catch (e) {} }
  if (!g || g.dono !== u.id) throw new Erro('Gravação não encontrada.', 404);
  return g;
}
async function transcreverGroq(buf, tipo) {
  if (!process.env.GROQ_API_KEY) throw new Erro('A transcrição não está ligada: falta a chave GROQ_API_KEY no Railway.');
  const fd = new FormData();
  const ext = /mp4|m4a/.test(tipo) ? 'm4a' : /ogg/.test(tipo) ? 'ogg' : 'webm';
  fd.append('file', new Blob([buf], { type: tipo || 'audio/webm' }), 'parte.' + ext);
  fd.append('model', process.env.GROQ_MODELO || 'whisper-large-v3-turbo');
  fd.append('language', 'pt');
  fd.append('response_format', 'text');
  fd.append('temperature', '0');
  const r = await fetch(process.env.ORA_GROQ_URL || 'https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + process.env.GROQ_API_KEY }, body: fd });
  const t = await r.text();
  if (!r.ok) throw new Erro('O Groq recusou a transcrição (' + r.status + '): ' + t.slice(0, 200));
  return t.trim();
}
async function transcreverParte(g, parte) {
  try { const buf = fs.readFileSync(parte.arq); parte.texto = await transcreverGroq(buf, parte.tipo); parte.erro = null; }
  catch (e) { parte.erro = e.message; }
}
app.post('/api/gravacao/:gid/parte', exigir, express.raw({ type: () => true, limit: '60mb' }), rota(async (req, res) => {
  const gid = req.params.gid, g = acharGravacao(gid, req.u), n = Math.max(0, Math.min(999, parseInt(req.query.n, 10) || 0));
  if (!req.body || !req.body.length) return res.json({ ok: true, vazio: true });
  const arq = path.join(GRAVACOES, gid + '-' + n + '.audio');
  fs.writeFileSync(arq, req.body);
  let parte = g.partes.find(x => x.n === n);
  if (!parte) { parte = { n }; g.partes.push(parte); }
  parte.arq = arq; parte.tipo = String(req.get('Content-Type') || 'audio/webm').slice(0, 60); parte.bytes = req.body.length;
  const p = transcreverParte(g, parte).then(() => salvarGravacao(gid, g));
  g.pendentes.set(n, p); await p; g.pendentes.delete(n);
  res.json({ ok: !parte.erro, erro: parte.erro || null, caracteres: (parte.texto || '').length });
}));

app.use('/api', express.json({ limit: '5mb' }));

/* Login */
const tentativas = new Map();
function limitar(req) {
  const ip = req.ip, agora = Date.now(), l = (tentativas.get(ip) || []).filter(t => agora - t < 10 * 60e3);
  if (l.length >= 12) throw new Erro('Muitas tentativas. Espere alguns minutos.', 429);
  l.push(agora); tentativas.set(ip, l);
}
app.get('/api/estado', (req, res) => res.json({ primeiroAcesso: db.usuarios.length === 0, logado: !!(usuarioDe(req) && !usuarioDe(req).trocarSenha), semDisco: !dadosPersistentes() }));
app.post('/api/primeiro-acesso', rota((req, res) => {
  if (db.usuarios.length) throw new Erro('O administrador já foi criado. Entre com seu nome e senha.', 403);
  const u = { id: id('u'), nome: validarNome(req.body.nome), senha: hashSenha(validarSenha(req.body.senha)), admin: true, whatsapp: '', resumoHora: '07:30', resumoAtivo: false, criado: new Date().toISOString() };
  db.usuarios.push(u); abrirSessao(req, res, u); res.json({ eu: perfil(u) });
}));
app.post('/api/entrar', rota((req, res) => {
  limitar(req);
  const u = db.usuarios.find(x => normNome(x.nome) === normNome(req.body.nome));
  if (!u || !senhaConfere(req.body.senha, u.senha)) throw new Erro('Nome ou senha incorretos.', 401);
  if (u.senhaAte && Date.now() > u.senhaAte) throw new Erro('Essa senha temporária venceu. Peça outra ao administrador.', 401);
  abrirSessao(req, res, u); res.json({ eu: perfil(u), trocarSenha: !!u.trocarSenha });
}));
app.post('/api/sair', (req, res) => {
  const t = cookies(req).ora_sessao; if (t && db.sessoes[t]) { delete db.sessoes[t]; gravar(); avisos.sairDaSessao(sessaoHash(req)); }
  res.set('Set-Cookie', 'ora_sessao=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax'); res.json({ ok: true });
});

/* Sincronização: cada missão, reunião, hábito etc. é um item. Itens privados só voltam para o dono. */
app.get('/api/sync', exigir, rota((req, res) => {
  const desde = Number(req.query.desde) || 0, u = req.u, itens = [];
  for (const k in db.itens) {
    const i = db.itens[k];
    if (i.seq <= desde) continue;
    if (!i.privado || i.dono === u.id) itens.push({ col: i.col, id: i.id, dados: i.apagado ? null : i.dados, apagado: !!i.apagado });
    else if (i.col === 'missoes') itens.push({ col: i.col, id: i.id, dados: null, apagado: true }); // virou pessoal de outra pessoa: some da tela dos demais
  }
  res.json({ agora: db.seq, itens, equipe: equipePublica(), eu: perfil(u) });
}));
app.post('/api/itens', exigir, rota((req, res) => {
  const ops = Array.isArray(req.body.ops) ? req.body.ops.slice(0, 2000) : [], u = req.u;
  let aceitos = 0;
  for (const op of ops) {
    if (!op || !COLS.has(op.col) || typeof op.id !== 'string' || !op.id || op.id.length > 120 || /[\u0000-\u001f]/.test(op.id)) continue;
    if (op.col === 'prefs' && op.id !== u.id) continue;
    if (op.col === 'meta' && op.id !== 'cidade') continue;
    const k = op.col + '|' + op.id, atual = db.itens[k];
    if (atual && atual.privado && atual.dono !== u.id) continue;
    if (op.apagado) {
      if (atual && !atual.apagado) { const lib = (db.drive && db.drive.liberados) || {}, drv = op.col === 'missoes' && !atual.privado ? [...drvIdsEm(atual.dados)].filter(i => lib[i]) : [];
        db.itens[k] = { col: op.col, id: op.id, dono: atual.dono, privado: atual.privado, apagado: true, dados: null, seq: ++db.seq }; if (drv.length) db.itens[k].drv = drv; aceitos++; }
      continue;
    }
    const dados = op.dados;
    if (!dados || typeof dados !== 'object' || Array.isArray(dados) || JSON.stringify(dados).length > 400000) continue;
    const privado = SEMPRE_PRIVADAS.has(op.col) || (op.col === 'missoes' && !!dados.privada);
    if (privado) {
      const levandoParaSi = op.col === 'missoes' && atual && !atual.privado && atual.dados && atual.dados.resp === u.id;
      if (atual && !atual.apagado && atual.dono !== u.id && !levandoParaSi) continue;
      if ('dono' in dados || op.col === 'missoes') dados.dono = u.id;
    }
    db.itens[k] = { col: op.col, id: op.id, dono: privado ? u.id : (atual && atual.dono) || u.id, privado, apagado: false, dados, seq: ++db.seq };
    avisos.mudou(atual, db.itens[k], u); drvLiberar(atual, db.itens[k], u);
    aceitos++;
  }
  if (aceitos) gravar();
  res.json({ agora: db.seq, aceitos });
}));

/* Equipe */
app.get('/api/equipe', exigir, (req, res) => res.json({ equipe: equipePublica() }));
app.post('/api/equipe', exigir, exigirAdmin, rota((req, res) => {
  const nome = validarNome(req.body.nome);
  if (db.usuarios.some(x => normNome(x.nome) === normNome(nome))) throw new Erro('Já existe alguém com esse nome.');
  const u = { id: id('u'), nome, senha: hashSenha(validarSenha(req.body.senha)), admin: false, whatsapp: '', resumoHora: '07:30', resumoAtivo: false, criado: new Date().toISOString() };
  db.usuarios.push(u); gravar(); res.json({ equipe: equipePublica() });
}));
app.patch('/api/equipe/:id', exigir, exigirAdmin, rota((req, res) => {
  const u = db.usuarios.find(x => x.id === req.params.id); if (!u) throw new Erro('Pessoa não encontrada.', 404);
  if (req.body.nome !== undefined) u.nome = validarNome(req.body.nome);
  if (req.body.senha) { porSenha(u, req.body.senha); for (const t in db.sessoes) if (db.sessoes[t].uid === u.id) delete db.sessoes[t]; avisos.removerPessoa(u.id); }
  if (req.body.admin !== undefined && u.id !== req.u.id) u.admin = !!req.body.admin;
  gravar(); res.json({ equipe: equipePublica() });
}));
app.post('/api/equipe/:id/senha-temporaria', exigir, exigirAdmin, rota((req, res) => {
  const u = db.usuarios.find(x => x.id === req.params.id); if (!u) throw new Erro('Pessoa não encontrada.', 404);
  if (u.id === req.u.id) throw new Erro('A sua senha você troca em "Sua conta".');
  const senha = senhaSorteada(); porSenha(u, senha, true);
  for (const t in db.sessoes) if (db.sessoes[t].uid === u.id) delete db.sessoes[t];
  avisos.removerPessoa(u.id); gravar(); res.json({ senha, horas: HORAS_TEMPORARIA });
}));
app.delete('/api/equipe/:id', exigir, exigirAdmin, rota((req, res) => {
  if (req.params.id === req.u.id) throw new Erro('Você não pode remover a si mesmo.');
  const u = db.usuarios.find(x => x.id === req.params.id); if (!u) throw new Erro('Pessoa não encontrada.', 404);
  db.usuarios = db.usuarios.filter(x => x.id !== u.id);
  for (const t in db.sessoes) if (db.sessoes[t].uid === u.id) delete db.sessoes[t];
  avisos.removerPessoa(u.id);
  for (const k in db.itens) { const i = db.itens[k]; if (i.privado && i.dono === u.id && !i.apagado) db.itens[k] = Object.assign({}, i, { apagado: true, dados: null, seq: ++db.seq }); }
  gravar(); res.json({ equipe: equipePublica() });
}));
app.patch('/api/eu', exigir, rota((req, res) => {
  const u = req.u, b = req.body;
  if (b.nome !== undefined) { const n = validarNome(b.nome); if (db.usuarios.some(x => x.id !== u.id && normNome(x.nome) === normNome(n))) throw new Erro('Já existe alguém com esse nome.'); u.nome = n; }
  if (b.senha) {
    limitar(req);
    if (!senhaConfere(b.atual, u.senha)) throw new Erro('A senha atual não confere.', 403);
    porSenha(u, b.senha);
    const atual = cookies(req).ora_sessao;
    for (const t in db.sessoes) if (db.sessoes[t].uid === u.id && t !== atual) delete db.sessoes[t];
  }
  if (b.whatsapp !== undefined) u.whatsapp = String(b.whatsapp).replace(/[^\d+() -]/g, '').slice(0, 20);
  if (b.resumoHora !== undefined && /^\d{2}:\d{2}$/.test(b.resumoHora)) u.resumoHora = b.resumoHora;
  if (b.resumoAtivo !== undefined) u.resumoAtivo = !!b.resumoAtivo;
  gravar(); res.json({ eu: perfil(u) });
}));

/* Avisos no aparelho: cada pessoa liga, escolhe os tipos, testa e desliga no próprio aparelho.
   O endereço do aparelho só vem no corpo do pedido, nunca na URL. */
function exigirAvisos(req, res, next) { if (!avisosLiberados(req.u)) return res.status(403).json({ erro: 'Os avisos ainda não estão liberados para a sua conta.' }); next(); }
app.post('/api/avisos/estado', exigir, exigirAvisos, rota((req, res) => res.json(avisos.estado(req.u, req.body.endereco))));
app.post('/api/avisos/ligar', exigir, exigirAvisos, rota((req, res) => {
  const erro = avisos.ligar(req.u, req.body, sessaoHash(req)); if (erro) throw new Erro(erro);
  res.json(avisos.estado(req.u, req.body.inscricao.endpoint));
}));
app.post('/api/avisos/desligar', exigir, rota((req, res) => { avisos.desligar(req.u, String(req.body.endereco || '')); res.json({ ok: true }); }));
app.post('/api/avisos/teste', exigir, exigirAvisos, rota(async (req, res) => {
  const erro = await avisos.testar(req.u, String(req.body.endereco || '')); if (erro) throw new Erro(erro);
  res.json({ ok: true });
}));

/* ---------- Resumo diário no WhatsApp ---------- */
const CITACOES = [
  ['Fazei tudo por amor, nada por obrigação.', 'São Francisco de Sales'],
  ['A ociosidade é inimiga da alma.', 'São Bento'],
  ['Não podemos fazer grandes coisas, apenas pequenas coisas com grande amor.', 'Santa Teresa de Calcutá'],
  ['Servi ao Senhor com alegria.', 'São João Bosco'],
  ['Em tudo amar e servir.', 'Santo Inácio de Loyola'],
  ['Reza, espera e não te preocupes.', 'São Pio de Pietrelcina'],
  ['Tudo o que fizerdes, fazei-o de bom coração, como para o Senhor.', 'São Paulo, Colossenses 3,23']
];
function itensVisiveis(col, u) {
  const l = [];
  for (const k in db.itens) { const i = db.itens[k]; if (i.col === col && !i.apagado && (!i.privado || i.dono === u.id)) l.push(i.dados); }
  return l;
}
function montarResumo(u) {
  const { data } = agoraNoFuso();
  const tags = {}; itensVisiveis('tags', u).forEach(t => { tags[t.id] = t.nome; });
  const abertas = itensVisiveis('missoes', u).filter(m => !m.feita);
  const minhas = abertas.filter(m => !m.privada && m.resp === u.id);
  const hoje = minhas.filter(m => m.data === data), atras = minhas.filter(m => m.data && m.data < data).sort((a, b) => a.data < b.data ? -1 : 1);
  const aprovar = abertas.filter(m => !m.privada && m.aprovador === u.id && m.aprov && m.aprov.estado === 'aguardando');
  const ajustes = minhas.filter(m => m.aprov && m.aprov.estado === 'ajustes');
  const pessoais = abertas.filter(m => m.privada && m.dono === u.id && m.data && m.data <= data);
  const reunioes = itensVisiveis('reunioes', u).filter(r => r.data === data && (r.pessoas || []).includes(u.id)).sort((a, b) => (a.inicio || '') < (b.inicio || '') ? -1 : 1);
  const habitos = itensVisiveis('habitos', u).filter(h => h.dono === u.id);
  const linha = m => '• ' + m.titulo + ((m.tags || []).length ? ' — ' + m.tags.map(t => tags[t]).filter(Boolean).join(', ') : '');
  const dataTxt = new Date(data + 'T12:00:00Z').toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const p = ['*Bom dia, ' + u.nome + '!*', '_' + dataTxt.charAt(0).toUpperCase() + dataTxt.slice(1) + '_', ''];
  const bloco = (tit, l) => { if (l.length) p.push('*' + tit + ' (' + l.length + ')*', ...l, ''); };
  bloco('Reuniões', reunioes.map(r => '• ' + (r.inicio || '') + ' ' + r.titulo + (r.local ? ' — ' + r.local : '')));
  bloco('Missões de hoje', hoje.map(linha));
  bloco('Atrasadas', atras.map(linha));
  bloco('Para você aprovar', aprovar.map(linha));
  bloco('Ajustes pedidos', ajustes.map(m => linha(m) + (m.aprov.nota ? '\n   _' + m.aprov.nota + '_' : '')));
  bloco('Pessoal', pessoais.map(m => '• ' + m.titulo));
  bloco('Hábitos', habitos.map(h => '• ' + h.nome + (h.minimo ? ' (mínimo: ' + h.minimo + ')' : '')));
  if (p.length === 3) p.push('Nenhuma missão para hoje. Deo gratias!', '');
  const c = CITACOES[Math.floor(Math.random() * CITACOES.length)];
  p.push('“' + c[0] + '” — ' + c[1]);
  if (APP_URL) p.push('', 'Abrir o Ora et Labora: ' + APP_URL);
  return p.join('\n');
}
function numeroWhatsapp(n) { let d = String(n || '').replace(/\D/g, ''); if (d.length === 10 || d.length === 11) d = '55' + d; return d; }
function provedor() {
  if (process.env.ZAPI_INSTANCIA && process.env.ZAPI_TOKEN) return 'zapi';
  if (process.env.EVOLUTION_URL && process.env.EVOLUTION_INSTANCIA && process.env.EVOLUTION_CHAVE) return 'evolution';
  return null;
}
async function enviarWhatsapp(num, texto) {
  const phone = numeroWhatsapp(num), qual = provedor();
  if (phone.length < 12) throw new Erro('Número de WhatsApp inválido. Use DDD + número.');
  if (!qual) throw new Erro('O WhatsApp do servidor ainda não foi configurado. Veja o passo do WhatsApp no guia.');
  let r;
  if (qual === 'zapi') {
    const h = { 'Content-Type': 'application/json' }; if (process.env.ZAPI_CLIENT_TOKEN) h['Client-Token'] = process.env.ZAPI_CLIENT_TOKEN;
    r = await fetch('https://api.z-api.io/instances/' + encodeURIComponent(process.env.ZAPI_INSTANCIA) + '/token/' + encodeURIComponent(process.env.ZAPI_TOKEN) + '/send-text',
      { method: 'POST', headers: h, body: JSON.stringify({ phone, message: texto }) });
  } else {
    r = await fetch(process.env.EVOLUTION_URL.replace(/\/$/, '') + '/message/sendText/' + encodeURIComponent(process.env.EVOLUTION_INSTANCIA),
      { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: process.env.EVOLUTION_CHAVE }, body: JSON.stringify({ number: phone, text: texto }) });
  }
  if (!r.ok) { const t = await r.text().catch(() => ''); throw new Erro('O provedor de WhatsApp recusou o envio (' + r.status + '). ' + t.slice(0, 160), 502); }
}
app.post('/api/whatsapp/teste', exigir, rota(async (req, res) => {
  if (!req.u.whatsapp) throw new Erro('Salve seu número de WhatsApp primeiro.');
  await enviarWhatsapp(req.u.whatsapp, montarResumo(req.u));
  res.json({ ok: true });
}));
function minutos(h) { const [a, b] = String(h).split(':').map(Number); return a * 60 + b; }
async function rodarResumos() {
  const { data, hora } = agoraNoFuso(), agora = minutos(hora);
  for (const u of db.usuarios) {
    if (!u.resumoAtivo || !u.whatsapp || db.enviados[u.id] === data) continue;
    const alvo = minutos(u.resumoHora || '07:30');
    if (agora < alvo || agora > alvo + 120) continue;
    db.enviados[u.id] = data; gravar();
    try { await enviarWhatsapp(u.whatsapp, montarResumo(u)); console.log('[resumo] enviado para ' + u.nome); }
    catch (e) { console.error('[resumo] falhou para ' + u.nome + ': ' + e.message); }
  }
}
setInterval(() => { rodarResumos().catch(e => console.error(e)); backupDiario(); }, 30000);

app.get('/api/ia/estado', exigir, (req, res) => res.json({ transcricao: !!process.env.GROQ_API_KEY, extracao: !!process.env.ANTHROPIC_API_KEY }));
app.post('/api/gravacao', exigir, rota((req, res) => {
  const gid = id('g'), g = { dono: req.u.id, reuniao: String(req.body.reuniao || '').slice(0, 120), em: new Date().toISOString(), partes: [], pendentes: new Map() };
  gravacoes.set(gid, g); salvarGravacao(gid, g);
  res.json({ id: gid, transcricao: !!process.env.GROQ_API_KEY, extracao: !!process.env.ANTHROPIC_API_KEY });
}));
/* Claude lê a transcrição e devolve ata + demandas no formato das missões */
const FERRAMENTA_ATA = {
  name: 'registrar_reuniao',
  description: 'Registra a ata da reunião e as demandas (tarefas) que surgiram nela.',
  input_schema: {
    type: 'object',
    properties: {
      resumo: { type: 'string', description: 'Resumo da reunião em 2 a 5 frases, em português.' },
      decisoes: { type: 'array', items: { type: 'string' }, description: 'Decisões tomadas, uma por item. Vazio se não houve.' },
      demandas: {
        type: 'array',
        description: 'Cada tarefa concreta que alguém precisa fazer depois da reunião. Não invente tarefas; só o que foi combinado ou pedido.',
        items: {
          type: 'object',
          properties: {
            titulo: { type: 'string', description: 'Título curto e acionável, começando por verbo (até 90 caracteres).' },
            descricao: { type: 'string', description: 'Detalhes úteis ditos na reunião: contexto, links, como entregar. Pode ficar vazio.' },
            responsavel: { type: 'string', description: 'Nome exato de alguém da lista da equipe, ou vazio se não ficou claro.' },
            data: { type: 'string', description: 'Prazo no formato AAAA-MM-DD, calculado a partir da data de hoje. Vazio se não houve prazo.' },
            cliente: { type: 'string', description: 'Nome exato de um cliente da lista, ou vazio.' },
            peso: { type: 'string', enum: ['minima', 'leve', 'media', 'ardua', 'heroica'], description: 'Esforço: minima (minutos), leve (até 1h), media (meio dia), ardua (1 a 2 dias), heroica (vários dias).' },
            tipo: { type: 'string', enum: ['', 'reuniao', 'rapida', 'mensagem', 'trafego', 'complexa'], description: 'rapida = tarefa curta; mensagem = mandar mensagem ou cobrar alguém; trafego = anúncios e campanhas; complexa = trabalho grande; reuniao = assunto para outra reunião.' },
            trecho: { type: 'string', description: 'Frase curta da transcrição que originou a demanda.' }
          },
          required: ['titulo', 'responsavel', 'data', 'peso']
        }
      }
    },
    required: ['resumo', 'decisoes', 'demandas']
  }
};
async function extrairAta(texto, ctx) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Erro('A leitura das demandas não está ligada: falta a chave ANTHROPIC_API_KEY no Railway.');
  ctx = ctx && typeof ctx === 'object' ? ctx : {};
  const lista = (a) => (Array.isArray(a) ? a : []).map(x => String(x).slice(0, 60)).slice(0, 80).join(', ') || '(nenhum)';
  const sistema = (ctx.tipo === 'ata'
    ? 'Você é o secretário de uma agência de marketing brasileira. Lê a ata pronta de uma reunião (escrita por alguém da equipe ou gerada pelo Meet/Zoom) e registra um resumo curto, as decisões e as demandas que ela pede.'
    : 'Você é o secretário de uma agência de marketing brasileira. Lê a transcrição de uma reunião (feita automaticamente, pode ter erros de reconhecimento de voz e não identifica quem fala) e registra a ata e as demandas.') + ' Escreva em português do Brasil. Use apenas nomes das listas dadas; se um nome ouvido for parecido com um da lista, use o da lista. Prazos relativos ("sexta", "semana que vem", "amanhã") viram datas a partir de hoje. Não crie demandas genéricas nem repetidas.';
  const usuario = 'Hoje: ' + String(ctx.hoje || '').slice(0, 60) + '\nReunião: ' + String(ctx.titulo || '').slice(0, 200) +
    '\nParticipantes: ' + lista(ctx.participantes) + '\nEquipe (responsáveis possíveis): ' + lista(ctx.equipe) + '\nClientes: ' + lista(ctx.clientes) +
    (ctx.quem ? '\nQuem gravou: ' + String(ctx.quem).slice(0, 60) + ' (quando alguém diz "eu faço", e não dá para saber quem, deixe o responsável vazio)' : '') +
    (ctx.tipo === 'ata' ? '\n\nAta:\n"""\n' : '\n\nTranscrição:\n"""\n') + texto.slice(0, 180000) + '\n"""';
  const r = await fetch(process.env.ORA_ANTHROPIC_URL || 'https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    /* tool_choice "auto": alguns modelos novos não aceitam forçar a ferramenta; se vier texto, lemos o JSON dele */
    body: JSON.stringify({ model: process.env.ANTHROPIC_MODELO || 'claude-sonnet-5-5', max_tokens: 8000, system: sistema + ' Responda sempre chamando a ferramenta registrar_reuniao, uma única vez, sem texto antes ou depois.', tools: [FERRAMENTA_ATA], tool_choice: { type: 'auto' }, messages: [{ role: 'user', content: usuario }] })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Erro('O Claude recusou a leitura (' + r.status + '): ' + String((j.error && j.error.message) || '').slice(0, 200));
  const bloco = (j.content || []).find(c => c.type === 'tool_use');
  let a = bloco && bloco.input;
  if (!a) {
    const txt = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
    const ini = txt.indexOf('{'), fim = txt.lastIndexOf('}');
    try { a = JSON.parse(txt.slice(ini, fim + 1)); } catch (e) { a = null; }
  }
  if (!a || typeof a !== 'object') throw new Erro('O Claude não devolveu a ata. Tente de novo.');
  return { resumo: String(a.resumo || ''), decisoes: (a.decisoes || []).map(String).slice(0, 40), demandas: (a.demandas || []).slice(0, 60).map(d => ({ titulo: String(d.titulo || '').slice(0, 200), descricao: String(d.descricao || '').slice(0, 2000), responsavel: String(d.responsavel || ''), data: /^\d{4}-\d{2}-\d{2}$/.test(d.data || '') ? d.data : '', cliente: String(d.cliente || ''), peso: d.peso || 'media', tipo: d.tipo || '', trecho: String(d.trecho || '').slice(0, 300) })) };
}
function guardarTranscricao(texto, nome, u) {
  const aid = id('a'), buf = Buffer.from(texto, 'utf8');
  fs.writeFileSync(path.join(ANEXOS, aid), buf);
  db.anexos[aid] = { nome: String(nome || 'transcricao').slice(0, 180) + '.txt', tipo: 'text/plain; charset=utf-8', tam: buf.length, dono: u.id, em: new Date().toISOString() };
  gravar(); return { id: aid, nome: db.anexos[aid].nome, tipo: 'text/plain', tam: buf.length };
}
app.post('/api/gravacao/:gid/finalizar', exigir, rota(async (req, res) => {
  const gid = req.params.gid, g = acharGravacao(gid, req.u);
  await Promise.all(Array.from(g.pendentes.values()));
  for (const p of g.partes) if (!p.texto && p.arq && fs.existsSync(p.arq)) await transcreverParte(g, p);   /* tenta de novo o que falhou */
  salvarGravacao(gid, g);
  const falhas = g.partes.filter(p => !p.texto && p.erro);
  const texto = g.partes.slice().sort((a, b) => a.n - b.n).map(p => p.texto || '').filter(Boolean).join('\n\n');
  if (!texto) throw new Erro(falhas.length ? falhas[0].erro : 'Não deu para ouvir nada na gravação. Confira se o áudio da aba foi compartilhado.');
  const ctx = req.body.contexto || {};
  const anexo = guardarTranscricao(texto, 'Transcrição · ' + (ctx.titulo || 'reunião'), req.u);
  let ata = null, erroAta = null;
  try { ata = await extrairAta(texto, Object.assign({}, ctx, { quem: req.u.nome })); } catch (e) { erroAta = e.message; }
  for (const p of g.partes) if (p.arq) { try { fs.unlinkSync(p.arq); } catch (e) {} }   /* o áudio não fica guardado, só o texto */
  try { fs.unlinkSync(arqGravacao(gid)); } catch (e) {}
  gravacoes.delete(gid);
  res.json({ transcricao: anexo, caracteres: texto.length, ata, erroAta, partesComFalha: falhas.length });
}));
/* ler de novo uma transcrição já guardada (quando a leitura das demandas falhou) */
app.post('/api/ia/reler', exigir, rota(async (req, res) => {
  const aid = String(req.body.anexo || ''), a = /^a[\w-]+$/.test(aid) && db.anexos[aid];
  if (!a) throw new Erro('Transcrição não encontrada.', 404);
  const texto = fs.readFileSync(path.join(ANEXOS, aid), 'utf8');
  const ata = await extrairAta(texto, Object.assign({}, req.body.contexto || {}, { quem: req.u.nome }));
  res.json({ ata });
}));
app.post('/api/ia/extrair', exigir, rota(async (req, res) => {
  const texto = String(req.body.texto || '').trim(), ehAta = req.body.tipo === 'ata';
  if (texto.length < (ehAta ? 10 : 40)) throw new Erro(ehAta ? 'Cole a ata da reunião.' : 'Cole a transcrição inteira da reunião.');
  const ctx = Object.assign({}, req.body.contexto || {}, { tipo: ehAta ? 'ata' : 'transcricao' });
  const anexo = guardarTranscricao(texto, (ehAta ? 'Ata · ' : 'Transcrição · ') + (ctx.titulo || 'reunião'), req.u);
  /* ata pronta: guarda sempre; a leitura das demandas é opcional e, se falhar, a ata fica salva mesmo assim */
  if (ehAta) {
    if (req.body.ler === false) return res.json({ transcricao: anexo, ata: null });
    let ata = null, erroAta = null;
    try { ata = await extrairAta(texto, Object.assign({}, ctx, { quem: req.u.nome })); } catch (e) { erroAta = e.message; }
    return res.json({ transcricao: anexo, ata, erroAta });
  }
  const ata = await extrairAta(texto, Object.assign({}, ctx, { quem: req.u.nome }));
  res.json({ transcricao: anexo, ata });
}));

/* ---------- Porta do JARVIS: o assistente do Mac lê e cuida das missões sem abrir a tela ----------
 * Liga com a variável JARVIS_TOKEN_SHA256 no Railway: a impressão digital (SHA-256, em hex) da chave
 * que fica só no Mac do JARVIS; assim o servidor nunca guarda a chave em si. JARVIS_TOKEN (a chave
 * inteira, 32+ caracteres) também serve. Sem nenhuma das duas, nada disto existe.
 * O JARVIS age como JARVIS_USUARIO (nome de alguém da equipe; padrão: o administrador).
 * Desde 13/12/2026 a porta faz tudo o que a tela faz no dia a dia, inclusive apagar (missão, reunião,
 * hábito, anexo); o JARVIS só apaga com a palavra-código do Richar ou quando ele pede aquele item. */
const JARVIS_TOKEN = String(process.env.JARVIS_TOKEN || ''), JARVIS_SHA = String(process.env.JARVIS_TOKEN_SHA256 || '').trim().toLowerCase();
function hashToken(t) { return crypto.createHash('sha256').update(String(t)).digest(); }
const JARVIS_HASH = /^[0-9a-f]{64}$/.test(JARVIS_SHA) ? Buffer.from(JARVIS_SHA, 'hex') : JARVIS_TOKEN.length >= 32 ? hashToken(JARVIS_TOKEN) : null;
function exigirJarvis(req, res, next) {
  if (!JARVIS_HASH) return res.status(404).type('text').send('Página não encontrada.');
  const m = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!m || !crypto.timingSafeEqual(hashToken(m[1]), JARVIS_HASH)) {
    try { limitar(req); } catch (e) { return res.status(429).json({ erro: e.message }); }
    return res.status(401).json({ erro: 'Chave do JARVIS inválida.' });
  }
  const alvo = normNome(process.env.JARVIS_USUARIO || '');
  const u = (alvo && db.usuarios.find(x => normNome(x.nome) === alvo)) || db.usuarios.find(x => x.admin);
  if (!u) return res.status(503).json({ erro: 'Ainda não há ninguém cadastrado no Ora et Labora.' });
  req.u = u; next();
}
const TIPOS = ['reuniao', 'rapida', 'mensagem', 'trafego', 'complexa'];
function nomePessoa(uid) { const p = db.usuarios.find(x => x.id === uid); return p ? p.nome : null; }
function clientesMapa(u) { const o = {}; itensVisiveis('tags', u).forEach(t => { if (t && t.id) o[t.id] = t.nome; }); return o; }
function acharPorNome(lista, nome, oque) {   // exato; senão, começo do nome; senão, contém (só se for único)
  const n = normNome(nome); if (!n) return null;
  let l = lista.filter(x => normNome(x.nome) === n);
  if (!l.length && n.length >= 3) l = lista.filter(x => normNome(x.nome).startsWith(n));
  if (!l.length && n.length >= 3) l = lista.filter(x => normNome(x.nome).includes(n));
  if (l.length === 1) return l[0];
  throw new Erro(l.length ? oque + ' "' + nome + '" é ambíguo: ' + l.map(x => x.nome).join(', ') + '.' : oque + ' "' + nome + '" não encontrado.', l.length ? 409 : 404);
}
function pessoaId(nome) { return acharPorNome(db.usuarios, nome, 'Pessoa').id; }
function clientesIds(nomes, u) {
  const tags = itensVisiveis('tags', u).filter(t => t && t.id && t.nome);
  return (Array.isArray(nomes) ? nomes : [nomes]).filter(Boolean).slice(0, 10).map(n => acharPorNome(tags, String(n), 'Cliente').id);
}
function dataOk(d) { if (d === null || d === '') return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d))) throw new Erro('Data no formato AAAA-MM-DD.'); return String(d); }
function texto(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max); }
function missaoItem(mid, u) {
  const i = db.itens['missoes|' + mid];
  if (!i || i.apagado || (i.privado && i.dono !== u.id)) throw new Erro('Missão não encontrada.', 404);
  return i;
}
function registrarHist(m, u, t) { m.historico = m.historico || []; m.historico.push({ em: new Date().toISOString(), por: u.id, t: t + ' (pelo JARVIS)' }); if (m.historico.length > 60) m.historico = m.historico.slice(-60); }
function gravarMissao(m, i, u) { const antes = db.itens['missoes|' + m.id]; db.itens['missoes|' + m.id] = { col: 'missoes', id: m.id, dono: m.privada ? (m.dono || (i ? i.dono : u.id)) : i ? i.dono : u.id, privado: !!m.privada, apagado: false, dados: m, seq: ++db.seq }; drvLiberar(antes, db.itens['missoes|' + m.id], u); gravar(); avisos.mudou(antes, db.itens['missoes|' + m.id], u); }
function resumoMissao(m, cli, hoje, completa) {
  const r = { id: m.id, titulo: m.titulo, resp: nomePessoa(m.resp), data: m.data || null, feita: !!m.feita, atrasada: !m.feita && !!m.data && m.data < hoje,
    peso: m.peso || 'media', tipo: m.tipo || null, clientes: (m.tags || []).map(t => cli[t]).filter(Boolean), privada: !!m.privada,
    aprovador: m.aprovador ? nomePessoa(m.aprovador) : null, aprovacao: m.aprov ? m.aprov.estado || null : null,
    subtarefas: (m.subs || []).length, comentarios: (m.comentarios || []).length, repete: m.recorrencia || null };
  if (m.area) r.area = m.area;
  if ((m.anexos || []).length) r.anexos = m.anexos.length;
  if (!completa) { if (m.descricao) r.descricao = String(m.descricao).slice(0, 280); return r; }
  return Object.assign(r, { descricao: m.descricao || '', feitaEm: m.feitaEm || null,
    entrega: (m.entrega && m.entrega.length ? m.entrega : m.aprov && m.aprov.links) || [], entregaComentario: m.entregaComentario || (m.aprov && m.aprov.comentario) || null,
    criadaPor: nomePessoa(m.criadaPor), criadaEm: m.criadaEm || null,
    subs: (m.subs || []).map(s => ({ titulo: s.titulo, resp: nomePessoa(s.resp), feita: !!s.feita })),
    ultimosComentarios: (m.comentarios || []).slice(-10).map(c => ({ por: nomePessoa(c.por), em: c.em, texto: c.texto })),
    historico: (m.historico || []).slice(-10).map(h => ({ por: nomePessoa(h.por), em: h.em, t: h.t })) });
}
/* As prioridades que o Richar marca na tela ficam nas preferências dele (prefs.prioridades);
   a porta conta quais missões são prioridade, para o Vorssaint grifar como a tela grifa. */
function prioridadesDe(u) {
  const i = db.itens['prefs|' + u.id], p = i && !i.apagado && i.dados && i.dados.prioridades;
  return new Set(Array.isArray(p) ? p : []);
}
function comPrioridade(r, pri) { if (pri.has(r.id) && !r.feita) r.prioridade = true; return r; }
const jarvis = express.Router();
jarvis.use(exigirJarvis);
jarvis.get('/contexto', (req, res) => {
  const { data, hora } = agoraNoFuso();
  res.json({ eu: req.u.nome, hoje: data, hora, equipe: db.usuarios.map(u => u.nome), clientes: Object.values(clientesMapa(req.u)).sort(), pesos: ['minima', 'leve', 'media', 'ardua', 'heroica'], tipos: TIPOS });
});
jarvis.get('/missoes', rota((req, res) => {
  const q = req.query, u = req.u, hoje = agoraNoFuso().data, cli = clientesMapa(u);
  const estado = ['abertas', 'feitas', 'todas'].includes(q.estado) ? q.estado : 'abertas';
  const resp = q.resp ? pessoaId(q.resp) : null, cliente = q.cliente ? clientesIds(q.cliente, u)[0] : null;
  const de = q.de ? dataOk(q.de) : null, ate = q.ate ? dataOk(q.ate) : null, busca = normNome(q.busca || '');
  const limite = Math.max(1, Math.min(200, parseInt(q.limite, 10) || 50));
  let l = itensVisiveis('missoes', u).filter(m => m && m.id && (estado === 'todas' || (estado === 'feitas') === !!m.feita));
  if (q.privadas === '1') l = l.filter(m => m.privada && m.dono === u.id);
  if (q.area) { const a = normNome(q.area); l = l.filter(m => m.area && normNome(m.area) === a); }
  if (resp) l = l.filter(m => m.resp === resp);
  if (cliente) l = l.filter(m => (m.tags || []).includes(cliente));
  if (de) l = l.filter(m => m.data && m.data >= de);
  if (ate) l = l.filter(m => m.data && m.data <= ate);
  if (busca) l = l.filter(m => normNome(m.titulo + ' ' + (m.descricao || '')).includes(busca));
  l.sort((a, b) => (a.data || '9999') < (b.data || '9999') ? -1 : (a.data || '9999') > (b.data || '9999') ? 1 : 0);
  const pri = prioridadesDe(u);
  res.json({ hoje, total: l.length, missoes: l.slice(0, limite).map(m => comPrioridade(resumoMissao(m, cli, hoje), pri)) });
}));
jarvis.get('/resumo', (req, res) => {
  manterSeries();
  const u = req.u, hoje = agoraNoFuso().data, cli = clientesMapa(u);
  const pri = prioridadesDe(u), abertas = itensVisiveis('missoes', u).filter(m => m && !m.feita), r = m => comPrioridade(resumoMissao(m, cli, hoje), pri);
  const minhas = abertas.filter(m => (m.privada ? m.dono : m.resp) === u.id);
  res.json({ hoje, eu: u.nome,
    hojeMinhas: minhas.filter(m => m.data === hoje).map(r),
    atrasadasMinhas: minhas.filter(m => m.data && m.data < hoje).map(r),
    paraEuAprovar: abertas.filter(m => !m.privada && m.aprovador === u.id && m.aprov && m.aprov.estado === 'aguardando').map(r),
    ajustesPedidos: minhas.filter(m => m.aprov && m.aprov.estado === 'ajustes').map(r),
    equipeAtrasadas: abertas.filter(m => !m.privada && m.data && m.data < hoje && m.resp !== u.id).map(r),
    reunioesHoje: itensVisiveis('reunioes', u).filter(x => x && x.data === hoje && !x.feita).sort((a, b) => (a.inicio || '') < (b.inicio || '') ? -1 : 1).map(x => resumoReuniao(x, cli)) });
});
jarvis.get('/missoes/:id', rota((req, res) => {
  res.json(resumoMissao(missaoItem(req.params.id, req.u).dados, clientesMapa(req.u), agoraNoFuso().data, true));
}));
function aplicarCampos(m, b, u) {
  if (b.titulo !== undefined) { m.titulo = texto(b.titulo, 200); if (!m.titulo) throw new Erro('A missão precisa de um título.'); }
  if (b.descricao !== undefined) m.descricao = texto(b.descricao, 5000);
  if (b.resp !== undefined) m.resp = b.resp ? pessoaId(b.resp) : u.id;
  if (b.data !== undefined) m.data = dataOk(b.data);
  if (b.peso !== undefined) { if (!PESOS_OK.has(b.peso)) throw new Erro('Peso: minima, leve, media, ardua ou heroica.'); m.peso = b.peso; }
  if (b.tipo !== undefined) m.tipo = b.tipo ? texto(b.tipo, 30) : null;
  if (b.clientes !== undefined) m.tags = clientesIds(b.clientes, u);
  if (b.aprovador !== undefined) m.aprovador = b.aprovador ? pessoaId(b.aprovador) : null;
  if (b.recorrencia !== undefined) m.recorrencia = recOk(b.recorrencia);
  if (b.area !== undefined) m.area = b.area ? areaOk(b.area, u) : null;
}
/* áreas da vida (Minha área): as da pessoa (prefs.areas) ou as padrão da tela */
const AREAS_PADRAO = ['Saúde', 'Trabalho', 'Vida espiritual', 'Estudos', 'Hobbies', 'Casamento', 'Crianças'];
function areasDe(u) { const a = prefsDe(u).areas; return Array.isArray(a) && a.length ? a : AREAS_PADRAO.slice(); }
function areaOk(v, u) { const n = normNome(v), a = areasDe(u).find(x => normNome(x) === n); if (!a) throw new Erro('Área "' + v + '" não existe. Áreas: ' + areasDe(u).join(', ') + '.'); return a; }
const PESOS_OK = new Set(['minima', 'leve', 'media', 'ardua', 'heroica']);
// O dono (primeiro administrador) aprova toda missão de equipe cujo responsável é outra pessoa.
function aprovDono(m) { const d = db.usuarios.find(x => x.admin); if (d && !m.privada && !m.feita && m.resp && m.resp !== d.id) m.aprovador = d.id; }
jarvis.post('/missoes', rota((req, res) => {
  const u = req.u, b = req.body || {}, agora = new Date().toISOString();
  const m = { id: 'm' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex').slice(0, 4), titulo: '', descricao: '', resp: u.id, data: null, peso: 'media',
    feita: false, feitaEm: null, tags: [], anexos: [], subs: [], recorrencia: null, tipo: null, aprovador: null, aprov: null,
    privada: !!b.privada, dono: b.privada ? u.id : null, area: null, criadaPor: u.id, criadaEm: agora };
  aplicarCampos(m, Object.assign({ titulo: '' }, b), u);
  if (m.privada) m.resp = u.id; else m.area = null;
  aprovDono(m);
  registrarHist(m, u, 'criou a missão');
  gravarMissao(m, null, u);
  res.json(resumoMissao(m, clientesMapa(u), agoraNoFuso().data, true));
}));
jarvis.patch('/missoes/:id', rota((req, res) => {
  const u = req.u, i = missaoItem(req.params.id, u), m = JSON.parse(JSON.stringify(i.dados)), b = req.body || {};
  const mudou = ['titulo', 'descricao', 'resp', 'data', 'peso', 'tipo', 'clientes', 'aprovador', 'recorrencia', 'area', 'privada'].filter(k => b[k] !== undefined);
  if (!mudou.length) throw new Erro('Nada para mudar. Campos: titulo, descricao, resp, data, peso, tipo, clientes, aprovador, recorrencia, privada, area.');
  if (b.recorrencia !== undefined && b.recorrencia && !m.data && b.data === undefined) throw new Erro('Missão que se repete precisa de data.');
  if (m.feita) throw new Erro('Essa missão já foi cumprida; reabra pelo app se precisar mudar.');
  // levar para a Minha área e de volta, como a tela (paraPessoal / paraEquipe)
  if (b.privada === true && !m.privada) {
    if (m.resp !== u.id) throw new Erro('Só dá para levar para a Minha área as missões em que ' + u.nome + ' é o responsável.', 409);
    m.privada = true; m.dono = u.id; m.resp = u.id; m.aprovador = null; m.aprov = null;
  } else if (b.privada === false && m.privada) {
    if (m.dono !== u.id) throw new Erro('Essa missão pessoal não é sua.', 403);
    m.privada = false; m.resp = m.dono || u.id; m.dono = null; m.area = null;
  }
  if (b.area !== undefined && !m.privada && b.area) throw new Erro('Área só vale em missão pessoal (privada).');
  aplicarCampos(m, b, u);
  if (m.privada) m.resp = m.dono; else m.area = null;
  aprovDono(m);
  registrarHist(m, u, 'mudou ' + mudou.join(', '));
  gravarMissao(m, i, u);
  res.json(resumoMissao(m, clientesMapa(u), agoraNoFuso().data, true));
}));
// marcar ou tirar das prioridades de hoje: a mesma lista que a estrela da tela usa (prefs.prioridades)
jarvis.post('/missoes/:id/prioridade', rota((req, res) => {
  const u = req.u, m = missaoItem(req.params.id, u).dados, p = prefsDe(u), ligar = (req.body || {}).ligar !== false;
  if (ligar && m.feita) throw new Erro('Essa missão já foi cumprida.', 409);
  const outras = (Array.isArray(p.prioridades) ? p.prioridades : []).filter(id => { const i = db.itens['missoes|' + id]; return id !== m.id && i && !i.apagado && i.dados && !i.dados.feita; });
  p.prioridades = ligar ? outras.concat(m.id) : outras;
  gravarPrefs(u, p);
  res.json({ ok: true, prioridade: ligar, total: p.prioridades.length });
}));
jarvis.post('/missoes/:id/comentarios', rota((req, res) => {
  const u = req.u, i = missaoItem(req.params.id, u), m = JSON.parse(JSON.stringify(i.dados)), t = texto((req.body || {}).texto, 3000);
  if (!t) throw new Erro('Comentário vazio.');
  const mencoes = db.usuarios.filter(p => normNome(t).includes('@' + normNome(p.nome))).map(p => p.id);
  m.comentarios = m.comentarios || [];
  m.comentarios.push({ id: 'c' + crypto.randomBytes(6).toString('hex'), por: u.id, em: new Date().toISOString(), texto: t, mencoes, via: 'jarvis' });
  gravarMissao(m, i, u);
  res.json({ ok: true, comentarios: m.comentarios.length });
}));
/* ── Reuniões, concluir e subtarefas pelo JARVIS (15/11/2026). Fazem o mesmo que a tela:
   recorrência, aprovação e histórico. Apagar continua só no app. ── */
function resumoReuniao(r, cli, prevista) {
  return { id: r.id, prevista: !!prevista, titulo: r.titulo, data: r.data, inicio: r.inicio || '', fim: r.fim || '', local: r.local || '', descricao: r.descricao ? String(r.descricao).slice(0, 280) : '',
    pessoas: (r.pessoas || []).map(nomePessoa).filter(Boolean), clientes: (r.tags || []).map(t => cli[t]).filter(Boolean), feita: !!r.feita, repete: r.recorrencia || null,
    ata: !!(r.ata && (r.ata.transcricao || r.ata.resumo)), ata_em: (r.ata && r.ata.em) || '' };
}
function horaOk(h, campo) { if (h === null || h === '') return ''; if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(h))) throw new Erro(campo + ' no formato HH:MM.'); return String(h); }
function reuniaoItem(rid) {
  const i = db.itens['reunioes|' + rid];
  if (!i || i.apagado || !i.dados) throw new Erro('Reunião não encontrada.', 404);
  return i;
}
function gravarReuniao(r, i, u) { db.itens['reunioes|' + r.id] = { col: 'reunioes', id: r.id, dono: i ? i.dono : u.id, privado: false, apagado: false, dados: r, seq: ++db.seq }; gravar(); }
function camposReuniao(r, b, u) {
  if (b.titulo !== undefined) { r.titulo = texto(b.titulo, 200); if (!r.titulo) throw new Erro('A reunião precisa de um título.'); }
  if (b.data !== undefined) { r.data = dataOk(b.data); if (!r.data) throw new Erro('A reunião precisa de uma data.'); }
  if (b.inicio !== undefined) { r.inicio = horaOk(b.inicio, 'Início'); if (!r.inicio) throw new Erro('A reunião precisa de um horário de início.'); }
  if (b.fim !== undefined) r.fim = horaOk(b.fim, 'Fim');
  if (r.fim && r.fim <= r.inicio) throw new Erro('O fim precisa ser depois do início.');
  if (b.local !== undefined) r.local = texto(b.local, 200);
  if (b.descricao !== undefined) r.descricao = texto(b.descricao, 5000);
  if (b.pessoas !== undefined) { const l = (Array.isArray(b.pessoas) ? b.pessoas : [b.pessoas]).filter(Boolean).slice(0, 30).map(n => pessoaId(String(n))); r.pessoas = l.length ? Array.from(new Set(l)) : [u.id]; }
  if (b.clientes !== undefined) r.tags = clientesIds(b.clientes, u);
  if (b.recorrencia !== undefined) { r.recorrencia = recOk(b.recorrencia); if (r.recorrencia && !r.serie) r.serie = r.id; }
}
/* repetição: os mesmos valores da tela (Não se repete, Todo dia, Dias úteis, Toda semana, Quinzenal,
   Todo mês, e o personalizado "cada:N:dia|semana|mes|ano[:dias da semana 0-6]") */
const REC_NOMES = { 'diaria': 'diaria', 'todo dia': 'diaria', 'todos os dias': 'diaria', 'uteis': 'uteis', 'dias uteis': 'uteis',
  'semanal': 'semanal', 'toda semana': 'semanal', 'quinzenal': 'quinzenal', 'mensal': 'mensal', 'todo mes': 'mensal' };
function recOk(v) {
  if (v === null || v === undefined || v === '' || v === false || normNome(v) === 'nao se repete') return null;
  const n = normNome(v);
  if (REC_NOMES[n]) return REC_NOMES[n];
  if (lerRec(n)) return n;
  throw new Erro('Repetição: diaria, uteis, semanal, quinzenal, mensal, ou "cada:N:dia|semana|mes|ano" (semana pode ter os dias: cada:1:semana:1,3 = segunda e quarta).');
}
function proximaReuniaoData(base, rec, minimo) {
  const d = new Date(base + 'T00:00:00Z'), dd = d.getUTCDate(), lim = new Date(minimo + 'T00:00:00Z');
  let g = 0;
  do { if (!passoRec(d, rec, dd)) return null; } while (d < lim && ++g < 3000);
  return d.toISOString().slice(0, 10);
}
function maisDias(ds, n) { const d = new Date(ds + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function ultimasDasSeries() {
  const series = {};
  for (const k in db.itens) {
    const i = db.itens[k];
    if (i.col !== 'reunioes' || i.apagado || !i.dados || !i.dados.serie) continue;
    const u = series[i.dados.serie];
    if (!u || i.dados.data > u.dados.data) series[i.dados.serie] = i;
  }
  return series;
}
/* o mesmo que a tela faz ao abrir (manterSeriesReunioes): a reunião que se repete ganha a próxima
   quando a última já passou ou foi feita. O id é o mesmo que a tela daria, então não duplica. */
function manterSeries() {
  const hoje = agoraNoFuso().data, series = ultimasDasSeries();
  let criou = false;
  for (const k in series) {
    const i = series[k], u = i.dados;
    if (!u.recorrencia || (u.data >= hoje && !u.feita)) continue;
    const nd = proximaReuniaoData(u.data, u.recorrencia, u.data < hoje ? hoje : maisDias(hoje, 1)); if (!nd) continue;
    const nid = 'r' + k + '@' + nd; if (db.itens['reunioes|' + nid]) continue;
    const r = { id: nid, serie: k, titulo: u.titulo, data: nd, inicio: u.inicio, fim: u.fim || '', pessoas: (u.pessoas || []).slice(), local: u.local || '',
      descricao: u.descricao || '', tags: (u.tags || []).slice(), recorrencia: u.recorrencia, exemplo: !!u.exemplo, criadaPor: u.criadaPor, feita: false };
    db.itens['reunioes|' + nid] = { col: 'reunioes', id: nid, dono: i.dono, privado: false, apagado: false, dados: r, seq: ++db.seq };
    criou = true;
  }
  if (criou) gravar();
}
/* as próximas vezes de cada série até `ate`, que ainda não existem como reunião (como a agenda da tela mostra) */
function previstasAte(de, ate, u) {
  const hoje = agoraNoFuso().data, out = [], series = ultimasDasSeries(), reais = new Set(itensVisiveis('reunioes', u).map(r => r && r.data + '|' + normNome(r.titulo)));
  for (const k in series) {
    const x = series[k].dados; if (!x.recorrencia) continue;
    const d = new Date(x.data + 'T00:00:00Z'), dd = d.getUTCDate();
    let g = 0;
    while (passoRec(d, x.recorrencia, dd) && ++g < 400) {
      const ds = d.toISOString().slice(0, 10); if (ds > ate) break;
      if (ds >= hoje && ds >= de && !reais.has(ds + '|' + normNome(x.titulo)) && !db.itens['reunioes|r' + k + '@' + ds]) out.push(Object.assign({}, x, { id: 'r' + k + '@' + ds, data: ds, feita: false }));
    }
  }
  return out;
}
jarvis.get('/reunioes', rota((req, res) => {
  const q = req.query, u = req.u, hoje = agoraNoFuso().data, cli = clientesMapa(u);
  const de = q.de ? dataOk(q.de) : hoje, ate = q.ate ? dataOk(q.ate) : null, busca = normNome(q.busca || '');
  const cliente = q.cliente ? clientesIds(q.cliente, u)[0] : null, pessoa = q.pessoa ? pessoaId(q.pessoa) : null;
  const limite = Math.max(1, Math.min(200, parseInt(q.limite, 10) || 60));
  manterSeries();
  const prev = new Set();
  let l = itensVisiveis('reunioes', u).filter(r => r && r.id && r.data && r.data >= de && (!ate || r.data <= ate));
  previstasAte(de, ate || maisDias(de, 60), u).forEach(r => { prev.add(r.id); l.push(r); });
  if (q.feitas !== '1') l = l.filter(r => !r.feita);
  if (cliente) l = l.filter(r => (r.tags || []).includes(cliente));
  if (pessoa) l = l.filter(r => (r.pessoas || []).includes(pessoa));
  if (busca) l = l.filter(r => normNome(r.titulo + ' ' + (r.descricao || '') + ' ' + (r.local || '')).includes(busca));
  l.sort((a, b) => (a.data + (a.inicio || '')) < (b.data + (b.inicio || '')) ? -1 : 1);
  res.json({ hoje, total: l.length, reunioes: l.slice(0, limite).map(r => resumoReuniao(r, cli, prev.has(r.id))) });
}));
/* a ata de uma reunião para o JARVIS (26/11): resumo, decisões, demandas e o texto da transcrição
   (o anexo que a tela guardou ao colar ou gravar). Só leitura. */
jarvis.get('/reunioes/:id/ata', rota((req, res) => {
  const r = reuniaoItem(req.params.id).dados, cli = clientesMapa(req.u), a = r.ata || {};
  let transcricao = '';
  const anexo = a.transcricao && a.transcricao.id;
  if (anexo && /^a[\w-]+$/.test(anexo) && db.anexos[anexo]) {
    try { transcricao = fs.readFileSync(path.join(ANEXOS, anexo), 'utf8').slice(0, 250000); } catch (e) { transcricao = ''; }
  }
  const hoje = agoraNoFuso().data;
  /* missões que já nasceram desta reunião (a tela guarda os ids em ata.demandas) e as sugestões que ficaram sem virar missão */
  const missoes = (a.demandas || []).slice(0, 60).map(mid => { try { return resumoMissao(missaoItem(String(mid), req.u).dados, cli, hoje, true); } catch (e) { return null; } }).filter(Boolean);
  const sugestoes = (a.sugestoes || []).slice(0, 60).filter(d => d && typeof d === 'object')
    .map(d => ({ titulo: d.titulo || '', descricao: d.descricao || '', responsavel: d.responsavel || '', data: d.data || '', cliente: d.cliente || '', trecho: d.trecho || '' }));
  res.json(Object.assign(resumoReuniao(r, cli), { descricao: r.descricao || '', pronta: !!a.pronta, resumo: a.resumo || '',
    decisoes: a.decisoes || [], missoes, sugestoes, transcricao, por: a.por ? nomePessoa(a.por) || '' : '' }));
}));
jarvis.post('/reunioes', rota((req, res) => {
  const u = req.u, b = req.body || {};
  const r = { id: 'm' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex').slice(0, 4), exemplo: false, criadaPor: u.id, feita: false,
    titulo: '', data: null, inicio: '', fim: '', pessoas: [u.id], local: '', descricao: '', tags: [], recorrencia: null };
  camposReuniao(r, Object.assign({ titulo: '', data: null, inicio: '' }, b), u);
  gravarReuniao(r, null, u);
  res.json(resumoReuniao(r, clientesMapa(u)));
}));
jarvis.patch('/reunioes/:id', rota((req, res) => {
  const u = req.u, b = req.body || {};
  manterSeries();
  if (!db.itens['reunioes|' + req.params.id]) {
    const p = previstasAte('0000-00-00', maisDias(agoraNoFuso().data, 400), u).find(x => x.id === req.params.id);
    if (p) { const base = ultimasDasSeries()[p.serie]; db.itens['reunioes|' + p.id] = { col: 'reunioes', id: p.id, dono: base ? base.dono : u.id, privado: false, apagado: false, dados: p, seq: ++db.seq }; }
  }
  const i = reuniaoItem(req.params.id), orig = i.dados, r = JSON.parse(JSON.stringify(orig));
  const campos = ['titulo', 'data', 'inicio', 'fim', 'local', 'descricao', 'pessoas', 'clientes', 'recorrencia'];
  const mudou = campos.filter(k => b[k] !== undefined);
  if (!mudou.length && b.feita === undefined) throw new Erro('Nada para mudar. Campos: ' + campos.join(', ') + ', feita, toda_serie.');
  const hoje = agoraNoFuso().data, cli = clientesMapa(u);
  camposReuniao(r, b, u);
  if (b.feita !== undefined) { r.feita = !!b.feita; r.feitaEm = r.feita ? new Date().toISOString() : null; r.feitaPor = r.feita ? u.id : null; }
  let outras = 0, avulsa = false;
  if (orig.serie && orig.recorrencia && b.toda_serie) {
    // muda a série toda: as próximas vezes que já existem recebem o mesmo (menos a data e o "feita")
    const comum = Object.assign({}, b); delete comum.data; delete comum.feita; delete comum.toda_serie;
    for (const k in db.itens) {
      const x = db.itens[k];
      if (x.col !== 'reunioes' || x.apagado || !x.dados || x.id === r.id || x.dados.serie !== orig.serie || x.dados.feita || x.dados.data < hoje) continue;
      const y = JSON.parse(JSON.stringify(x.dados)); camposReuniao(y, comum, u); gravarReuniao(y, x, u); outras++;
    }
  } else if (orig.serie && orig.recorrencia && b.data !== undefined && r.data !== orig.data) {
    // remarcar UMA vez de uma reunião que se repete: a série segue no dia de sempre e esta vira avulsa
    const ult = ultimasDasSeries()[orig.serie];
    if (ult && ult.id === orig.id) {
      let nd = proximaReuniaoData(orig.data, orig.recorrencia, maisDias(orig.data, 1)), g = 0;
      while (nd && db.itens['reunioes|r' + orig.serie + '@' + nd] && ++g < 20) nd = proximaReuniaoData(nd, orig.recorrencia, maisDias(nd, 1));
      const nid = nd && 'r' + orig.serie + '@' + nd;
      if (nid && !db.itens['reunioes|' + nid]) {
        const n = Object.assign(JSON.parse(JSON.stringify(orig)), { id: nid, data: nd, feita: false, feitaEm: null, feitaPor: null });
        db.itens['reunioes|' + nid] = { col: 'reunioes', id: nid, dono: i.dono, privado: false, apagado: false, dados: n, seq: ++db.seq };
      }
    }
    delete r.serie; r.recorrencia = null; avulsa = true;
  }
  gravarReuniao(r, i, u);   // a próxima de uma reunião que se repete a tela cria sozinha, como faz quando é marcada lá
  res.json(Object.assign(resumoReuniao(r, cli), { avulsa, outrasDaSerie: outras }));
}));

/* recorrência das missões: a mesma conta da tela (passoRec/proximaData) */
function lerRec(rec) {
  const p = String(rec || '').split(':'); if (p[0] !== 'cada') return null;
  const n = Math.max(1, Math.min(99, parseInt(p[1], 10) || 1)), un = p[2];
  if (!['dia', 'semana', 'mes', 'ano'].includes(un)) return null;
  const dias = (p[3] || '').split(',').filter(x => x !== '').map(Number).filter(x => x >= 0 && x <= 6);
  return { n, u: un, dias: un === 'semana' ? dias : [] };
}
function diasNoMes(d) { return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); }
function passoRec(d, rec, dd) {
  const mais = n => d.setUTCDate(d.getUTCDate() + n);
  if (rec === 'diaria') mais(1);
  else if (rec === 'uteis') { do { mais(1); } while (d.getUTCDay() === 0 || d.getUTCDay() === 6); }
  else if (rec === 'semanal') mais(7);
  else if (rec === 'quinzenal') mais(14);
  else if (rec === 'mensal') { d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(Math.min(dd, diasNoMes(d))); }
  else {
    const c = lerRec(rec); if (!c) return false;
    if (c.u === 'dia') mais(c.n);
    else if (c.u === 'semana' && !c.dias.length) mais(7 * c.n);
    else if (c.u === 'semana') {
      for (let k = 0; k < 8; k++) {
        mais(1);
        if (d.getUTCDay() === 1 && c.n > 1) mais(7 * (c.n - 1));
        if (c.dias.includes(d.getUTCDay())) break;
      }
    }
    else if (c.u === 'mes') { d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + c.n); d.setUTCDate(Math.min(dd, diasNoMes(d))); }
    else if (c.u === 'ano') { const mo = d.getUTCMonth(); d.setUTCDate(1); d.setUTCFullYear(d.getUTCFullYear() + c.n); d.setUTCMonth(mo); d.setUTCDate(Math.min(dd, diasNoMes(d))); }
    else return false;
  }
  return true;
}
function proximaData(base, rec, hoje) {
  if (!rec) return null;
  const b = new Date((base || hoje) + 'T00:00:00Z'), d = new Date(b), h = new Date(hoje + 'T00:00:00Z'), dd = b.getUTCDate();
  let guarda = 0;
  do { if (!passoRec(d, rec, dd)) return null; } while (d <= h && ++guarda < 3000);
  return d.toISOString().slice(0, 10);
}
function missaoNova(dados) { return Object.assign({ id: 'm' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex').slice(0, 4) }, dados); }
function precisaAprovacao(m) { return !!(m.aprovador && !m.privada && m.aprovador !== m.resp); }
jarvis.post('/missoes/:id/concluir', rota((req, res) => {
  const u = req.u, i = missaoItem(req.params.id, u), m = JSON.parse(JSON.stringify(i.dados)), b = req.body || {}, hoje = agoraNoFuso().data;
  if (m.feita) throw new Erro('Essa missão já foi cumprida.', 409);
  const links = (Array.isArray(b.links) ? b.links : b.links ? [b.links] : []).map(x => texto(x, 600)).filter(x => /^https?:\/\//i.test(x)).slice(0, 10);
  const comentario = texto(b.comentario, 3000);
  if (precisaAprovacao(m) && u.id !== m.aprovador) {
    // a tela faz o mesmo: quem precisa de aprovação envia, e a missão é cumprida quando for aprovada
    if (m.aprov && m.aprov.estado === 'aguardando') throw new Erro('Já está aguardando a aprovação de ' + nomePessoa(m.aprovador) + '.', 409);
    m.aprov = { estado: 'aguardando', em: new Date().toISOString(), por: u.id, links }; if (comentario) m.aprov.comentario = comentario;
    registrarHist(m, u, 'enviou para a aprovação de ' + nomePessoa(m.aprovador));
    gravarMissao(m, i, u);
    return res.json({ enviadaParaAprovacao: true, aprovador: nomePessoa(m.aprovador), missao: resumoMissao(m, clientesMapa(u), hoje) });
  }
  const aprovou = precisaAprovacao(m) && u.id === m.aprovador;
  (m.subs || []).forEach(s => { s.feita = true; });
  m.feita = true; m.feitaEm = new Date().toISOString();
  if (!m.privada) m.cidadeXp = 0;   // a cidade saiu do app; 0 faz o "voltar a fazer" da tela não descontar nada
  registrarHist(m, u, aprovou ? 'aprovou a entrega' : 'cumpriu a missão');
  if (aprovou) { if (m.aprov && m.aprov.links && m.aprov.links.length) m.entrega = m.aprov.links.slice(); if (m.aprov && m.aprov.comentario) m.entregaComentario = m.aprov.comentario; m.aprovadaPor = u.id; m.aprov = null; }
  else if (links.length) { m.entrega = links; if (comentario) m.entregaComentario = comentario; }
  gravarMissao(m, i, u);
  let proxima = null;
  const nd = m.recorrencia ? proximaData(m.data, m.recorrencia, hoje) : null;
  if (nd) {
    const c = missaoNova({ titulo: m.titulo, descricao: m.descricao || '', resp: m.resp, data: nd, peso: m.peso, feita: false, feitaEm: null, exemplo: !!m.exemplo, tags: (m.tags || []).slice(), anexos: [],
      subs: (m.subs || []).map(s => ({ id: 'm' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex').slice(0, 4), titulo: s.titulo, descricao: s.descricao || '', resp: s.resp, data: null, feita: false, tags: (s.tags || []).slice(), anexos: [] })),
      recorrencia: m.recorrencia, tipo: m.tipo || null, aprovador: m.aprovador || null, aprov: null, privada: !!m.privada, dono: m.dono || null, area: m.area || null,
      criadaPor: m.criadaPor || u.id, criadaEm: new Date().toISOString(), origem: m.origem || m.id });
    gravarMissao(c, i.privado ? { dono: i.dono } : null, u);
    proxima = { id: c.id, data: nd };
  }
  res.json({ cumprida: true, aprovou, proxima, missao: resumoMissao(m, clientesMapa(u), hoje) });
}));
jarvis.post('/missoes/:id/reabrir', rota((req, res) => {
  const u = req.u, i = missaoItem(req.params.id, u), m = JSON.parse(JSON.stringify(i.dados)), hoje = agoraNoFuso().data;
  if (!m.feita) throw new Erro('Essa missão não está cumprida.');
  const quando = m.feitaEm || '';
  m.feita = false; m.feitaEm = null; m.oferecida = false; delete m.cidadeXp;
  if (m.aprovadaPor) delete m.aprovadaPor;
  if (m.aprov && m.aprov.estado !== 'ajustes') m.aprov = null;
  registrarHist(m, u, 'voltou a missão para fazer');
  gravarMissao(m, i, u);
  let removida = null;
  if (m.recorrencia) {   // a repetição criada quando ela foi cumprida some, como na tela (senão a próxima fica duplicada)
    const raiz = m.origem || m.id;
    const filhas = itensVisiveis('missoes', u).filter(x => x && x.id !== m.id && !x.feita && x.origem === raiz && (!quando || (x.criadaEm || '') >= quando))
      .sort((a, b) => (a.criadaEm || '') < (b.criadaEm || '') ? 1 : -1);
    if (filhas[0]) { const k = 'missoes|' + filhas[0].id, f = db.itens[k]; db.itens[k] = { col: 'missoes', id: f.id, dono: f.dono, privado: f.privado, apagado: true, dados: null, seq: ++db.seq }; removida = filhas[0].id; gravar(); }
  }
  res.json({ reaberta: true, repeticaoRemovida: removida, missao: resumoMissao(m, clientesMapa(u), hoje) });
}));
jarvis.post('/missoes/:id/ajustes', rota((req, res) => {
  const u = req.u, i = missaoItem(req.params.id, u), m = JSON.parse(JSON.stringify(i.dados)), nota = texto((req.body || {}).nota, 3000);
  if (!nota) throw new Erro('Diga o que precisa ajustar.');
  if (!(m.aprov && m.aprov.estado === 'aguardando') || m.aprovador !== u.id) throw new Erro('Essa missão não está esperando a sua aprovação.', 409);
  m.aprov = { estado: 'ajustes', nota, em: new Date().toISOString(), por: u.id }; m.ajustes = (m.ajustes || 0) + 1;
  registrarHist(m, u, 'pediu ajustes: ' + nota);
  gravarMissao(m, i, u);
  res.json({ ok: true, missao: resumoMissao(m, clientesMapa(u), agoraNoFuso().data) });
}));
/* subtarefas: criar, editar, marcar e desmarcar (o índice é a posição na lista, começando em 1) */
jarvis.post('/missoes/:id/subtarefas', rota((req, res) => {
  const u = req.u, i = missaoItem(req.params.id, u), m = JSON.parse(JSON.stringify(i.dados)), b = req.body || {};
  if (m.feita) throw new Erro('Essa missão já foi cumprida; reabra antes de mexer nas subtarefas.');
  const titulos = (Array.isArray(b.titulos) ? b.titulos : [b.titulo]).map(t => texto(t, 200)).filter(Boolean).slice(0, 30);
  if (!titulos.length) throw new Erro('A subtarefa precisa de um título.');
  const resp = b.resp ? pessoaId(b.resp) : m.resp || u.id;
  m.subs = m.subs || [];
  titulos.forEach(t => m.subs.push({ id: 'm' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex').slice(0, 4), titulo: t, descricao: '', resp, data: null, feita: false, tags: [], anexos: [] }));
  registrarHist(m, u, titulos.length > 1 ? 'criou ' + titulos.length + ' subtarefas' : 'criou a subtarefa "' + titulos[0] + '"');
  gravarMissao(m, i, u);
  res.json(resumoMissao(m, clientesMapa(u), agoraNoFuso().data, true));
}));
jarvis.patch('/missoes/:id/subtarefas/:n', rota((req, res) => {
  const u = req.u, i = missaoItem(req.params.id, u), m = JSON.parse(JSON.stringify(i.dados)), b = req.body || {};
  const n = parseInt(req.params.n, 10), s = (m.subs || [])[n - 1];
  if (!s) throw new Erro('Subtarefa ' + req.params.n + ' não existe (a missão tem ' + (m.subs || []).length + ').', 404);
  if (m.feita) throw new Erro('Essa missão já foi cumprida; reabra antes de mexer nas subtarefas.');
  const mudou = [];
  if (b.titulo !== undefined) { s.titulo = texto(b.titulo, 200); if (!s.titulo) throw new Erro('A subtarefa precisa de um título.'); mudou.push('título'); }
  if (b.resp !== undefined) { s.resp = b.resp ? pessoaId(b.resp) : m.resp; mudou.push('responsável'); }
  if (b.feita !== undefined) { s.feita = !!b.feita; s.feitaEm = s.feita ? new Date().toISOString() : null; s.cidadeXp = 0; mudou.push(s.feita ? 'cumpriu' : 'reabriu'); }
  if (!mudou.length) throw new Erro('Nada para mudar. Campos: titulo, resp, feita.');
  registrarHist(m, u, 'subtarefa "' + s.titulo + '": ' + mudou.join(', '));
  gravarMissao(m, i, u);
  res.json(resumoMissao(m, clientesMapa(u), agoraNoFuso().data, true));
}));
/* Liturgia das Horas: as horas rezadas hoje e marcar/desmarcar uma, como o botão "Amém, rezei"
   da tela (um oferecimento privado do tipo 'hora'; vale +5 de Piedade, contado pela tela). */
const HORAS_LIT = ['laudes', 'tercia', 'sexta', 'noa', 'vesperas', 'completas'];
function horasRezadas(u, data) {
  return itensVisiveis('oferecimentos', u).filter(o => o && o.dono === u.id && o.tipo === 'hora' && o.data === data);
}
function respostaHoras(u, data) {
  const prefs = db.itens['prefs|' + u.id], feitas = horasRezadas(u, data);
  return { data, feitas: HORAS_LIT.filter(k => feitas.some(o => o.hora === k)),
    versiculos: feitas.filter(o => o.versiculo).map(o => ({ hora: o.hora, versiculo: o.versiculo })),
    lembrar: !(prefs && !prefs.apagado && prefs.dados && prefs.dados.horas === false) };
}
jarvis.get('/horas', rota((req, res) => {
  const data = req.query.data ? dataOk(String(req.query.data)) : agoraNoFuso().data;
  res.json(respostaHoras(req.u, data));
}));
jarvis.post('/horas', rota((req, res) => {
  const u = req.u, b = req.body || {}, hora = String(b.hora || ''), hoje = agoraNoFuso().data;
  if (!HORAS_LIT.includes(hora)) throw new Erro('Hora desconhecida: use ' + HORAS_LIT.join(', ') + '.');
  const feitas = horasRezadas(u, hoje).filter(o => o.hora === hora);
  if (b.feita === false) {
    feitas.forEach(o => { const k = 'oferecimentos|' + o.id, i = db.itens[k]; if (i) db.itens[k] = Object.assign({}, i, { apagado: true, dados: null, seq: ++db.seq }); });
    if (feitas.length) gravar();
  } else if (!feitas.length) {
    const oid = 'm' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex').slice(0, 4);
    const o = { id: oid, dono: u.id, tipo: 'hora', hora, data: hoje, em: new Date().toISOString(), via: 'jarvis' };
    db.itens['oferecimentos|' + oid] = { col: 'oferecimentos', id: oid, dono: u.id, privado: true, apagado: false, dados: o, seq: ++db.seq };
    gravar();
  }
  res.json(respostaHoras(u, hoje));
}));
/* Trabalho focado (o botão Foco da tela): blocos de 90 min com caminhada. O estado fica nas
   preferências da pessoa (prefs.foco), como a tela guarda, e a tela recebe pela sincronização. */
const FOCO_MIN = 90;
function prefsDe(u) { const i = db.itens['prefs|' + u.id]; return i && !i.apagado && i.dados ? JSON.parse(JSON.stringify(i.dados)) : {}; }
function gravarPrefs(u, p) { db.itens['prefs|' + u.id] = { col: 'prefs', id: u.id, dono: u.id, privado: true, apagado: false, dados: p, seq: ++db.seq }; gravar(); }
function focoMsDe(f) { if (!f) return 0; return (f.acum || 0) + (f.estado === 'foco' && f.inicio ? Date.now() - Date.parse(f.inicio) : 0); }
function focoRegistrarEm(p, ms, completo, hoje) {
  p.focoDias = p.focoDias || {}; const d = p.focoDias[hoje] || { min: 0, blocos: 0 };
  d.min += Math.round(ms / 60000); if (completo) d.blocos += 1; p.focoDias[hoje] = d;
  const ks = Object.keys(p.focoDias).sort(); while (ks.length > 120) delete p.focoDias[ks.shift()];
}
function respostaFoco(u) {
  const p = prefsDe(u), f = p.foco || null, hoje = agoraNoFuso().data;
  let missao = null;
  if (f && f.missao) { const m = itensVisiveis('missoes', u).find(x => x && x.id === f.missao); if (m) missao = { id: m.id, titulo: m.titulo }; }
  return { agora: new Date().toISOString(), alvoMin: FOCO_MIN,
    foco: f ? { estado: f.estado, inicio: f.inicio || null, acum: f.acum || 0, checks: f.checks || {},
                ms: f.estado === 'caminhada' ? Date.now() - Date.parse(f.inicio) : focoMsDe(f) } : null,
    missao, hoje: (p.focoDias || {})[hoje] || { min: 0, blocos: 0 }, ultimoWhats: p.ultimoWhats || null };
}
jarvis.get('/foco', rota((req, res) => res.json(respostaFoco(req.u))));
jarvis.post('/foco', rota((req, res) => {
  const u = req.u, b = req.body || {}, acao = String(b.acao || ''), hoje = agoraNoFuso().data;
  const p = prefsDe(u), f = p.foco || null, agora = new Date().toISOString();
  if (acao === 'iniciar') {
    let missao = b.missao ? String(b.missao) : null;
    if (missao && !itensVisiveis('missoes', u).some(x => x && x.id === missao)) throw new Erro('Missão não encontrada.', 404);
    if (f && f.estado === 'foco' && missao) f.missao = missao;
    else {
      // voltar da caminhada (ou recomeçar) mantém a missão do bloco anterior, como a tela
      if (!missao && f && f.missao) missao = f.missao;
      p.foco = { estado: 'foco', inicio: agora, acum: 0, missao, avisado: false };
    }
  } else if (acao === 'pausar') {
    if (!f || f.estado !== 'foco') throw new Erro('Não há bloco de foco rodando.', 409);
    f.acum = focoMsDe(f); f.estado = 'pausa'; f.inicio = null;
  } else if (acao === 'retomar') {
    if (!f || f.estado !== 'pausa') throw new Erro('O foco não está pausado.', 409);
    f.estado = 'foco'; f.inicio = agora;
  } else if (acao === 'caminhar') {
    if (!f) throw new Erro('Não há bloco de foco.', 409);
    if (f.estado !== 'caminhada') { const ms = focoMsDe(f); if (ms > 60000) focoRegistrarEm(p, ms, ms >= FOCO_MIN * 60000, hoje); }
    p.foco = { estado: 'caminhada', inicio: agora, acum: 0, missao: f.missao || null, checks: {} };
  } else if (acao === 'encerrar') {
    if (f && f.estado !== 'caminhada') { const ms = focoMsDe(f); if (ms > 60000) focoRegistrarEm(p, ms, ms >= FOCO_MIN * 60000, hoje); }
    p.foco = null;
  } else if (acao === 'check') {
    const k = String(b.item || ''), v = !!b.feito;
    if (k !== 'caminhar' && k !== 'whats') throw new Erro('Use item "caminhar" ou "whats".');
    if (!f || f.estado !== 'caminhada') throw new Erro('A lista é da pausa de caminhada.', 409);
    f.checks = f.checks || {}; p.focoDias = p.focoDias || {}; const d = p.focoDias[hoje] || { min: 0, blocos: 0 };
    if (v && !f.checks[k]) { if (k === 'whats') { d.whats = (d.whats || 0) + 1; p.ultimoWhats = agora; } else d.caminhadas = (d.caminhadas || 0) + 1; }
    if (!v && f.checks[k]) { if (k === 'whats') d.whats = Math.max(0, (d.whats || 0) - 1); else d.caminhadas = Math.max(0, (d.caminhadas || 0) - 1); }
    f.checks[k] = v; p.focoDias[hoje] = d;
  } else throw new Erro('Ação do foco: iniciar, pausar, retomar, caminhar, encerrar ou check.');
  gravarPrefs(u, p);
  res.json(respostaFoco(u));
}));
/* ── Acesso total pela porta (13/12/2026): apagar missão e reunião, hábitos, rotina da semana,
   áreas da vida, revisão semanal e anexos. Faz o mesmo que a tela; quem decide quando apagar é o
   JARVIS (só com a palavra-código ou quando o Richar pede aquele item). ── */
function apagarItem(col, iid) {
  const k = col + '|' + iid, i = db.itens[k];
  db.itens[k] = { col, id: iid, dono: i.dono, privado: i.privado, apagado: true, dados: null, seq: ++db.seq };
  gravar();
}
jarvis.delete('/missoes/:id', rota((req, res) => {
  const i = missaoItem(req.params.id, req.u), titulo = i.dados.titulo;
  apagarItem('missoes', i.id);   // como a tela: os arquivos anexados ficam no disco
  res.json({ apagada: true, id: i.id, titulo });
}));
jarvis.delete('/reunioes/:id', rota((req, res) => {
  const i = reuniaoItem(req.params.id), r = i.dados;
  apagarItem('reunioes', i.id);
  res.json({ apagada: true, id: i.id, titulo: r.titulo, data: r.data, repetia: !!(r.serie && r.recorrencia) });
}));

/* Hábitos (Minha área): o hábito {id, dono, nome, minimo, area, folga} e um registro por dia {id: hid|data, hab, tipo} */
const DIAS_NOMES = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
function diaDaSemana(ds) { return new Date(ds + 'T00:00:00Z').getUTCDay(); }
function folgaDe(v) {   // "dias em que vale" → folga (o complemento), como os botões D S T Q Q S S da tela
  if (v === null || v === undefined || v === '') return [];
  let vale = [];
  const lista = Array.isArray(v) ? v : [v];
  for (const x of lista) {
    if (typeof x === 'number') { vale.push(x); continue; }
    const n = normNome(x);
    if (['todos', 'todo dia', 'todos os dias', 'diario', 'diaria'].includes(n)) { vale.push(0, 1, 2, 3, 4, 5, 6); continue; }
    if (['uteis', 'dias uteis', 'segunda a sexta', 'seg a sex'].includes(n)) { vale.push(1, 2, 3, 4, 5); continue; }
    if (['fim de semana', 'fins de semana'].includes(n)) { vale.push(0, 6); continue; }
    if (/^\d$/.test(n)) { vale.push(+n); continue; }
    const fx = /^(\w+)\s+a\s+(\w+)$/.exec(n);
    const qual = w => DIAS_NOMES.findIndex(d => d.slice(0, 3) === w.slice(0, 3));
    if (fx && qual(fx[1]) >= 0 && qual(fx[2]) >= 0) { for (let k = qual(fx[1]); ; k = (k + 1) % 7) { vale.push(k); if (k === qual(fx[2])) break; } continue; }
    const k = n.length >= 3 ? qual(n) : -1;
    if (k < 0) throw new Erro('Dia "' + x + '" não entendido. Use nomes (segunda...), números 0-6 (0 = domingo), "uteis" ou "todos".');
    vale.push(k);
  }
  vale = vale.filter(d => d >= 0 && d <= 6);
  if (!vale.length) throw new Erro('O hábito precisa valer em pelo menos um dia.');
  return [0, 1, 2, 3, 4, 5, 6].filter(d => !vale.includes(d));
}
function resumoDias(folga) {
  const on = [0, 1, 2, 3, 4, 5, 6].filter(d => !(folga || []).includes(d));
  if (on.length === 7) return 'Todos os dias';
  if (on.join() === '1,2,3,4,5') return 'Segunda a sexta';
  if (on.join() === '1,2,3,4,5,6') return 'Segunda a sábado';
  return on.map(d => ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][d]).join(', ');
}
function habitosDe(u) { return itensVisiveis('habitos', u).filter(h => h && h.id && h.dono === u.id); }
function registrosDe(u, hid) { const o = {}; itensVisiveis('registros', u).forEach(r => { if (r && r.hab === hid && r.dono === u.id) o[r.data] = r; }); return o; }
function habitoItem(chave, u) {
  const l = habitosDe(u), h = l.find(x => x.id === chave) || acharPorNome(l, chave, 'Hábito');
  return db.itens['habitos|' + h.id];
}
function sequenciaHab(h, regs, hoje) {   // a mesma conta da tela: folga não quebra; feito na folga conta
  let d = hoje, n = 0, k = 0;
  if (!regs[d]) d = maisDias(d, -1);
  while (k++ < 3650) {
    if (regs[d]) n++; else if (!(h.folga || []).includes(diaDaSemana(d))) break;
    d = maisDias(d, -1);
    if ((h.folga || []).length >= 7) break;
  }
  return n;
}
function resumoHabito(h, u, hoje) {
  const regs = registrosDe(u, h.id), r = regs[hoje], ult = [];
  for (let i = 6; i >= 0; i--) { const d = maisDias(hoje, -i), x = regs[d]; ult.push({ data: d, feito: x ? x.tipo : (h.folga || []).includes(diaDaSemana(d)) ? 'folga' : null }); }
  return { id: h.id, nome: h.nome, minimo: h.minimo || '', area: h.area || '', dias: resumoDias(h.folga), folgaHoje: (h.folga || []).includes(diaDaSemana(hoje)),
    hoje: r ? r.tipo : null, sequencia: sequenciaHab(h, regs, hoje), ultimos7: ult };
}
function gravarPrivado(col, x, u) { db.itens[col + '|' + x.id] = { col, id: x.id, dono: u.id, privado: true, apagado: false, dados: x, seq: ++db.seq }; gravar(); }
function camposHabito(h, b, u) {
  if (b.nome !== undefined) { h.nome = texto(b.nome, 120); if (!h.nome) throw new Erro('O hábito precisa de um nome.'); }
  if (b.minimo !== undefined) h.minimo = texto(b.minimo, 200);
  if (b.area !== undefined) h.area = b.area ? areaOk(b.area, u) : '';
  if (b.dias !== undefined) h.folga = folgaDe(b.dias);
}
jarvis.get('/habitos', rota((req, res) => {
  const u = req.u, hoje = agoraNoFuso().data;
  res.json({ hoje, areas: areasDe(u), habitos: habitosDe(u).map(h => resumoHabito(h, u, hoje)) });
}));
jarvis.post('/habitos', rota((req, res) => {
  const u = req.u, b = req.body || {};
  const h = { id: 'h' + 'm' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex').slice(0, 4), dono: u.id, nome: '', minimo: '', area: '', folga: [], criadoEm: new Date().toISOString(), via: 'jarvis' };
  camposHabito(h, Object.assign({ nome: '' }, b), u);
  if (habitosDe(u).some(x => normNome(x.nome) === normNome(h.nome))) throw new Erro('Já existe o hábito "' + h.nome + '".', 409);
  gravarPrivado('habitos', h, u);
  res.json(resumoHabito(h, u, agoraNoFuso().data));
}));
jarvis.patch('/habitos/:id', rota((req, res) => {
  const u = req.u, i = habitoItem(req.params.id, u), h = JSON.parse(JSON.stringify(i.dados)), b = req.body || {};
  if (!['nome', 'minimo', 'area', 'dias'].some(k => b[k] !== undefined)) throw new Erro('Nada para mudar. Campos: nome, minimo, area, dias.');
  camposHabito(h, b, u);
  gravarPrivado('habitos', h, u);
  res.json(resumoHabito(h, u, agoraNoFuso().data));
}));
jarvis.post('/habitos/:id/registro', rota((req, res) => {
  const u = req.u, h = habitoItem(req.params.id, u).dados, b = req.body || {}, hoje = agoraNoFuso().data;
  const tipo = String(b.tipo || 'completo'), data = b.data ? dataOk(b.data) : hoje;
  if (data > hoje) throw new Erro('Não dá para marcar um dia que ainda não chegou.');
  const rid = h.id + '|' + data, atual = db.itens['registros|' + rid];
  if (tipo === 'desfazer') { if (atual && !atual.apagado) apagarItem('registros', rid); }
  else if (tipo === 'completo' || tipo === 'minimo') {
    if (tipo === 'minimo' && !h.minimo) throw new Erro('Esse hábito não tem versão mínima.');
    gravarPrivado('registros', { id: rid, hab: h.id, dono: u.id, data, tipo, em: new Date().toISOString(), via: 'jarvis' }, u);
  } else throw new Erro('Tipo: completo, minimo ou desfazer.');
  res.json(resumoHabito(h, u, hoje));
}));
jarvis.delete('/habitos/:id', rota((req, res) => {
  const u = req.u, i = habitoItem(req.params.id, u), h = i.dados;
  let regs = 0;
  for (const k in db.itens) { const x = db.itens[k]; if (x.col === 'registros' && !x.apagado && x.dados && x.dados.hab === h.id && x.dono === u.id) { apagarItem('registros', x.id); regs++; } }
  apagarItem('habitos', h.id);
  res.json({ apagado: true, id: h.id, nome: h.nome, registrosApagados: regs });
}));

/* Rotina da semana (prefs.rotina, o mesmo texto da tela) e áreas da vida (prefs.areas) */
const DIAS3 = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
function rotinaParse(txt) {   // a mesma leitura da tela
  const dias = [[], [], [], [], [], [], []]; let atuais = null;
  String(txt || '').split(/\r?\n/).forEach(lin => {
    const l = lin.trim(); if (!l) return;
    const m = l.match(/^(\d{1,2})(?:[:h]\s?(\d{2})|h)?\s*[-–·]?\s*(.+)$/i);
    if (m && +m[1] < 24) { if (atuais) { const min = (+m[1]) * 60 + (+(m[2] || 0)); atuais.forEach(d => dias[d].push({ min, t: m[3].trim() })); } return; }
    const ws = normNome(l).match(/[a-z]+/g) || []; if (!ws.length || DIAS3.indexOf(ws[0].slice(0, 3)) < 0) return;
    const sel = []; let ult = -1, faixa = false;
    ws.forEach(w => {
      if (w === 'a' || w === 'ate') { faixa = true; return; }
      const i = w.length >= 3 ? DIAS3.indexOf(w.slice(0, 3)) : -1; if (i < 0) return;
      if (faixa && ult >= 0) { for (let k = (ult + 1) % 7; k !== i; k = (k + 1) % 7) sel.push(k); }
      sel.push(i); ult = i; faixa = false;
    });
    atuais = sel.filter((x, j) => sel.indexOf(x) === j);
  });
  dias.forEach(d => { d.forEach((b, j) => { b.o = j; }); d.sort((a, b) => a.min - b.min || a.o - b.o); });
  return dias;
}
function hm(m) { return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
function respostaRotina(u) {
  const txt = prefsDe(u).rotina || '', { data, hora } = agoraNoFuso(), dias = rotinaParse(txt), n = minutos(hora);
  const ehEncerrar = t => /^(encerrar|fim d[oe]|parar o)\s+(o\s+)?(expediente|trabalho)/i.test(normNome(t));
  const hojeBl = dias[diaDaSemana(data)], bl = hojeBl.filter(b => !ehEncerrar(b.t));
  let agora = null, depois = null;
  bl.forEach(b => { if (b.min <= n) agora = b; else if (!depois) depois = b; });
  const enc = hojeBl.find(b => ehEncerrar(b.t));
  return { texto: txt, hoje: data, hora,
    agora: agora ? { hora: hm(agora.min), t: agora.t } : null, depois: depois ? { hora: hm(depois.min), t: depois.t } : null,
    encerrar: enc ? hm(enc.min) : null,
    dias: dias.map((d, k) => ({ dia: DIAS_NOMES[k], blocos: d.map(b => ({ hora: hm(b.min), t: b.t })) })) };
}
jarvis.get('/rotina', rota((req, res) => res.json(respostaRotina(req.u))));
jarvis.put('/rotina', rota((req, res) => {
  const u = req.u, b = req.body || {};
  if (typeof b.texto !== 'string') throw new Erro('Mande a rotina inteira em "texto" (o mesmo formato da tela).');
  const p = prefsDe(u); p.rotina = String(b.texto).replace(/\r/g, '').trim().slice(0, 20000);
  gravarPrefs(u, p);
  res.json(respostaRotina(u));
}));
jarvis.put('/areas', rota((req, res) => {
  const u = req.u, b = req.body || {};
  const l = (Array.isArray(b.areas) ? b.areas : String(b.areas || '').split(',')).map(x => texto(x, 60)).filter(Boolean).slice(0, 12);
  const p = prefsDe(u); p.areas = l.length ? l : AREAS_PADRAO.slice();
  gravarPrefs(u, p);
  res.json({ areas: p.areas });
}));

/* Revisão da semana: uma por semana (a segunda da semana; segunda e terça ainda revisam a semana anterior) */
function segundaDaSemana(hoje) { const dw = diaDaSemana(hoje); return maisDias(hoje, -((dw + 6) % 7) - (dw === 1 || dw === 2 ? 7 : 0)); }
function revisoesDe(u) { return itensVisiveis('revisoes', u).filter(r => r && r.dono === u.id); }
function respostaRevisao(u) {
  const hoje = agoraNoFuso().data, sem = segundaDaSemana(hoje), r = revisoesDe(u).find(x => x.semana === sem) || null, areas = areasDe(u);
  return { semana: sem, ate: maisDias(sem, 6), areas,
    atual: r ? { id: r.id, concluida: !!r.concluida, concluidaEm: r.concluidaEm || null, areas: r.areas || {}, faltam: areas.filter(a => !(r.areas || {})[a]) } : null,
    anteriores: revisoesDe(u).filter(x => x.concluida && x.semana !== sem).sort((a, b) => a.semana < b.semana ? 1 : -1).slice(0, 5)
      .map(x => ({ semana: x.semana, areas: x.areas || {} })) };
}
jarvis.get('/revisao', rota((req, res) => res.json(respostaRevisao(req.u))));
jarvis.post('/revisao', rota((req, res) => {
  const u = req.u, b = req.body || {}, sem = segundaDaSemana(agoraNoFuso().data);
  let r = revisoesDe(u).find(x => x.semana === sem);
  r = r ? JSON.parse(JSON.stringify(r)) : { id: 'm' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex').slice(0, 4), dono: u.id, semana: sem, areas: {}, concluida: false, criadaEm: new Date().toISOString() };
  if (!b.area && !b.concluir) throw new Erro('Mande "area" com "percebi" e "decidi", ou "concluir": true.');
  if (b.area) {
    const a = areaOk(b.area, u), x = Object.assign({}, (r.areas || {})[a] || {});
    if (b.percebi !== undefined) x.percebi = texto(b.percebi, 3000);
    if (b.decidi !== undefined) x.decidi = texto(b.decidi, 3000);
    r.areas = r.areas || {}; r.areas[a] = { percebi: x.percebi || '', decidi: x.decidi || '' };
  }
  if (b.concluir) { r.concluida = true; r.concluidaEm = new Date().toISOString(); }
  r.via = 'jarvis';
  gravarPrivado('revisoes', r, u);
  res.json(respostaRevisao(u));
}));

/* Anexos de missão: listar, anexar link, subir arquivo (como o /api/anexos da tela) e tirar */
function resumoAnexo(a) { const r = { id: a.id, nome: a.nome, tipo: a.tipo || '' }; if (a.tam) r.tam = a.tam; if (a.url) r.url = a.url; if (a.entrega) r.entrega = true; if (a.srv || db.anexos[a.id]) r.noServidor = true; return r; }
jarvis.get('/missoes/:id/anexos', rota((req, res) => {
  const m = missaoItem(req.params.id, req.u).dados;
  res.json({ id: m.id, titulo: m.titulo, anexos: (m.anexos || []).map(resumoAnexo),
    subtarefas: (m.subs || []).map((s, k) => ({ n: k + 1, titulo: s.titulo, anexos: (s.anexos || []).map(resumoAnexo) })).filter(s => s.anexos.length) });
}));
jarvis.post('/missoes/:id/anexos', rota((req, res) => {
  const u = req.u, i = missaoItem(req.params.id, u), m = JSON.parse(JSON.stringify(i.dados)), b = req.body || {};
  const url = texto(b.url, 1000);
  if (!/^https:\/\//i.test(url)) throw new Erro('Mande "url" com um link https (Google Drive ou outro).');
  const mime = /\/document\//.test(url) ? 'document' : /\/spreadsheets\//.test(url) ? 'spreadsheet' : /\/presentation\//.test(url) ? 'presentation' : /\/folders\//.test(url) ? 'folder' : '';
  const mg = /\/d\/([\w-]{10,})/.exec(url) || /[?&]id=([\w-]{10,})/.exec(url) || /folders\/([\w-]{10,})/.exec(url);
  const gid = 'g' + (mg ? mg[1] : 'm' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex').slice(0, 4));
  m.anexos = m.anexos || [];
  if (m.anexos.some(a => a.id === gid)) throw new Erro('Esse link já está anexado.', 409);
  const nome = texto(b.nome, 200) || 'Link';
  m.anexos.push({ id: gid, nome, tipo: 'drive', mime, url });
  registrarHist(m, u, 'anexou o link "' + nome + '"');
  gravarMissao(m, i, u);
  res.json({ ok: true, anexo: resumoAnexo(m.anexos[m.anexos.length - 1]), anexos: m.anexos.length });
}));
/* a pasta do Drive pelo caminho (["Clientes", "…", "Material recebido", "2026-12-23"], a partir de Meu Drive) vira anexo da missão */
jarvis.post('/missoes/:id/anexos/pasta', rota(async (req, res) => {
  missaoItem(req.params.id, req.u);
  const cam = Array.isArray(req.body && req.body.caminho) ? req.body.caminho.map(x => String(x)).filter(Boolean).slice(0, 12) : [];
  if (!cam.length) throw new Erro('Mande "caminho" com os nomes das pastas.');
  const f = await drvPorCaminho(cam);
  const u = req.u, i = missaoItem(req.params.id, u), m = JSON.parse(JSON.stringify(i.dados)); m.anexos = m.anexos || [];
  if (m.anexos.some(a => a.id === 'g' + f.id)) return res.json({ ok: true, ja: true, pasta: f.id });
  const nome = texto(req.body.nome, 200) || f.nome;
  m.anexos.push({ id: 'g' + f.id, nome, tipo: 'drive', mime: DRV_PASTA, url: 'https://drive.google.com/drive/folders/' + f.id });
  registrarHist(m, u, 'anexou a pasta "' + nome + '"');
  gravarMissao(m, i, u);
  res.json({ ok: true, pasta: f.id });
}));
/* subir arquivo: a rota fica registrada lá em cima, junto do /api/anexos, antes do leitor de JSON (aceita qualquer tipo) */
function anexoArquivoJarvis(req, res) {
  const u = req.u, i = missaoItem(req.params.id, u), m = JSON.parse(JSON.stringify(i.dados));
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Erro('Arquivo vazio.');
  const aid = id('a'), nome = (() => { try { return decodeURIComponent(req.get('X-Nome') || '') || 'arquivo'; } catch (e) { return 'arquivo'; } })().slice(0, 200);
  const tipo = String(req.get('Content-Type') || 'application/octet-stream').slice(0, 100);
  fs.writeFileSync(path.join(ANEXOS, aid), req.body);
  db.anexos[aid] = { nome, tipo, tam: req.body.length, dono: u.id, em: new Date().toISOString() };
  m.anexos = m.anexos || [];
  m.anexos.push({ id: aid, nome, tipo, tam: req.body.length, srv: true });
  registrarHist(m, u, 'anexou o arquivo "' + nome + '"');
  gravarMissao(m, i, u);
  res.json({ ok: true, anexo: resumoAnexo(m.anexos[m.anexos.length - 1]), anexos: m.anexos.length });
}
jarvis.delete('/missoes/:id/anexos/:aid', rota((req, res) => {
  const u = req.u, i = missaoItem(req.params.id, u), m = JSON.parse(JSON.stringify(i.dados)), aid = req.params.aid;
  let a = (m.anexos || []).find(x => x.id === aid);
  if (a) m.anexos = m.anexos.filter(x => x !== a);
  else (m.subs || []).forEach(s => { const y = (s.anexos || []).find(x => x.id === aid); if (y) { a = y; s.anexos = s.anexos.filter(x => x !== y); } });
  if (!a) throw new Erro('Anexo não encontrado nessa missão.', 404);
  if (/^a[\w-]+$/.test(aid) && db.anexos[aid]) { try { fs.unlinkSync(path.join(ANEXOS, aid)); } catch (e) {} delete db.anexos[aid]; }
  registrarHist(m, u, 'tirou o anexo "' + a.nome + '"');
  gravarMissao(m, i, u);
  res.json({ ok: true, removido: resumoAnexo(a), anexos: (m.anexos || []).length });
}));
app.use('/api/jarvis', jarvis);

/* ---------- Google Drive: uma conta Google (a do administrador) ligada ao Ora ----------
 * Variáveis no Railway: GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET (cliente OAuth "Aplicativo da Web").
 * O token de acesso fica guardado no volume, criptografado com uma chave tirada do GOOGLE_CLIENT_SECRET.
 * Quem não é administrador só enxerga a pasta "Ora et Labora" e as pastas ligadas aos clientes.
 */
const DRV_API = process.env.ORA_DRIVE_API || 'https://www.googleapis.com', DRV_TESTE = !NO_RAILWAY && !!process.env.ORA_DRIVE_API;
const DRV_TOKEN_URL = process.env.ORA_DRIVE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const DRV_ESCOPO = 'https://www.googleapis.com/auth/drive';
const DRV_PASTA = 'application/vnd.google-apps.folder';
const DRV_FORMATOS = {
  pdf: ['application/pdf', 'pdf'], docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  odt: ['application/vnd.oasis.opendocument.text', 'odt'], txt: ['text/plain', 'txt'], md: ['text/markdown', 'md'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'], ods: ['application/x-vnd.oasis.opendocument.spreadsheet', 'ods'], csv: ['text/csv', 'csv'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'], png: ['image/png', 'png'], jpg: ['image/jpeg', 'jpg'], svg: ['image/svg+xml', 'svg']
};
const DRV_EXPORTA = {
  'application/vnd.google-apps.document': ['pdf', 'docx', 'odt', 'txt', 'md'],
  'application/vnd.google-apps.spreadsheet': ['pdf', 'xlsx', 'ods', 'csv'],
  'application/vnd.google-apps.presentation': ['pdf', 'pptx', 'txt'],
  'application/vnd.google-apps.drawing': ['pdf', 'png', 'jpg', 'svg']
};
const DRV_NOVOS = { documento: 'application/vnd.google-apps.document', planilha: 'application/vnd.google-apps.spreadsheet', apresentacao: 'application/vnd.google-apps.presentation' };
const DRV_CAMPOS = 'id,name,mimeType,modifiedTime,size,webViewLink,iconLink,thumbnailLink,parents,lastModifyingUser(displayName,me),trashed,shortcutDetails(targetId,targetMimeType),videoMediaMetadata(durationMillis)';
function driveConfigurado() { return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET); }
function drvChave() { return crypto.createHash('sha256').update('ora-drive|' + String(process.env.GOOGLE_CLIENT_SECRET || '')).digest(); }
function drvCifrar(t) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', drvChave(), iv), x = Buffer.concat([c.update(String(t), 'utf8'), c.final()]); return [iv, c.getAuthTag(), x].map(b => b.toString('base64url')).join('.'); }
function drvDecifrar(s) { try { const [iv, tag, x] = String(s).split('.').map(p => Buffer.from(p, 'base64url')), d = crypto.createDecipheriv('aes-256-gcm', drvChave(), iv); d.setAuthTag(tag); return Buffer.concat([d.update(x), d.final()]).toString('utf8'); } catch (e) { return ''; } }
function driveConectado() { return !!(driveConfigurado() && db.drive && db.drive.refresh && drvDecifrar(db.drive.refresh)); }
function retornoDrive(req) { return (process.env.GOOGLE_REDIRECT_URI || (req.protocol + '://' + req.get('host') + '/api/drive/retorno')); }
const drvEstados = new Map();
let drvAcesso = { token: '', ate: 0 }, drvSobre = { em: 0, dados: null };
async function drvTokenForm(campos) {
  const r = await fetch(DRV_TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(Object.assign({ client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET }, campos)).toString() });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Erro(j.error === 'invalid_grant' ? 'A conexão com o Google expirou ou foi desfeita. O administrador precisa conectar o Drive de novo.' : 'O Google recusou o acesso (' + (j.error_description || j.error || r.status) + ').', 502); e.google = j.error; throw e; }
  return j;
}
async function drvToken() {
  if (!driveConectado()) throw new Erro('O Google Drive não está conectado.', 409);
  if (drvAcesso.token && Date.now() < drvAcesso.ate - 60e3) return drvAcesso.token;
  try {
    const j = await drvTokenForm({ grant_type: 'refresh_token', refresh_token: drvDecifrar(db.drive.refresh) });
    drvAcesso = { token: j.access_token, ate: Date.now() + (j.expires_in || 3600) * 1000 };
    return drvAcesso.token;
  } catch (e) { if (e.google === 'invalid_grant') { db.drive.refresh = ''; db.drive.caiu = new Date().toISOString(); gravar(); } throw e; }
}
async function drv(caminho, op) {
  op = op || {};
  const h = Object.assign({ Authorization: 'Bearer ' + await drvToken() }, op.headers || {});
  const r = await fetch((/^https?:/.test(caminho) ? '' : DRV_API) + caminho, { method: op.method || 'GET', headers: h, body: op.body });
  if (op.cru) { if (!r.ok) await drvFalha(r); return r; }
  if (r.status === 204) return {};
  if (!r.ok) await drvFalha(r);
  return r.json();
}
async function drvFalha(r) {
  const j = await r.json().catch(() => ({})), msg = (j.error && (j.error.message || j.error.status)) || ('erro ' + r.status);
  if (r.status === 404) throw new Erro('Esse arquivo ou pasta não está mais no Drive.', 404);
  if (r.status === 403 && /export.*(too large|limit)/i.test(msg)) throw new Erro('O Google só converte arquivos de até 10 MB. Baixe no formato original ou abra no Drive.', 413);
  if (r.status === 401) drvAcesso = { token: '', ate: 0 };
  throw new Erro('O Google Drive respondeu: ' + msg, r.status === 403 ? 403 : 502);
}
function drvQ(s) { return "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"; }
const DRV_LISTA_PARAMS = '&supportsAllDrives=true&includeItemsFromAllDrives=true';
async function drvAcharOuCriarPasta(nome, pai) {
  const q = 'name = ' + drvQ(nome) + ' and mimeType = ' + drvQ(DRV_PASTA) + ' and ' + drvQ(pai) + ' in parents and trashed = false';
  const l = await drv('/drive/v3/files?q=' + encodeURIComponent(q) + '&fields=files(id,name)&pageSize=1' + DRV_LISTA_PARAMS);
  if (l.files && l.files[0]) return l.files[0].id;
  const c = await drv('/drive/v3/files?fields=id&supportsAllDrives=true', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: nome, mimeType: DRV_PASTA, parents: [pai] }) });
  return c.id;
}
async function drvRaiz() {
  if (db.drive.raiz) {
    try { const f = await drv('/drive/v3/files/' + encodeURIComponent(db.drive.raiz) + '?fields=id,trashed&supportsAllDrives=true'); if (!f.trashed) return db.drive.raiz; } catch (e) { if (e.status !== 404) throw e; }
  }
  db.drive.raiz = await drvAcharOuCriarPasta(process.env.ORA_DRIVE_PASTA || 'Ora et Labora', 'root'); gravar();
  return db.drive.raiz;
}
function drvPastas() { db.drive = db.drive || {}; db.drive.pastas = db.drive.pastas || {}; return db.drive.pastas; }
async function drvPastaCliente(tid, u) {
  const t = itensVisiveis('tags', u).find(x => x && x.id === tid);
  if (!t) throw new Erro('Cliente não encontrado.', 404);
  const p = drvPastas()[tid];
  if (p && p.id) {
    try { const f = await drv('/drive/v3/files/' + encodeURIComponent(p.id) + '?fields=id,trashed&supportsAllDrives=true'); if (!f.trashed) return p.id; } catch (e) { if (e.status !== 404) throw e; }
    if (p.vinculada) throw new Erro('A pasta ligada a ' + t.nome + ' não existe mais no Drive. Ligue outra pasta.', 404);
  }
  const fid = await drvAcharOuCriarPasta(String(t.nome).slice(0, 120), await drvRaiz());
  drvPastas()[tid] = { id: fid }; gravar();
  return fid;
}
/* ---------- Quem vê o quê ----------
 * Administrador vê tudo. Os outros veem a pasta do Ora, as pastas dos clientes e o que um administrador pôs numa missão
 * da equipe (link na descrição, no comentário ou nos anexos). Link posto por quem não é administrador não abre nada novo. */
const DRV_LINK = /https:\/\/(?:drive|docs)\.google\.com\/[^\s"'\\<>)]*?(?:\/folders\/|\/d\/|[?&]id=)([\w-]{10,200})/g;
function drvIdsEm(x) { return new Set([...JSON.stringify(x || '').replace(/\\+_/g, '_').matchAll(DRV_LINK)].map(m => m[1])); }
function drvLiberar(antes, agora, u) {
  if (agora.col !== 'missoes' || agora.privado || !agora.dados) return;
  const nasceu = !antes || antes.privado || antes.apagado, tinha = !nasceu && antes.dados ? drvIdsEm(antes.dados) : new Set((antes && antes.apagado && antes.drv) || []);
  const novos = [...drvIdsEm(agora.dados)].filter(i => !tinha.has(i)); if (!novos.length) return;
  db.drive = db.drive || {}; const lib = db.drive.liberados = db.drive.liberados || {}, alheios = db.drive.alheios = db.drive.alheios || {};
  if (u.admin) {
    // desfazer, duplicar e repetir não são o administrador pondo o link: o que um colaborador tinha colado continua fechado
    const copia = i => nasceu && ((antes && antes.apagado) || Object.values(db.itens).some(x => x.col === 'missoes' && x.id !== agora.id && !x.privado && x.dados && x.dados.titulo === agora.dados.titulo && drvIdsEm(x.dados).has(i)));
    for (const i of novos) if (!alheios[i] || !copia(i)) { lib[i] = 1; delete alheios[i]; }
    return;
  }
  const abertos = new Set();
  for (const k in db.itens) { const x = db.itens[k]; if (x.col === 'missoes' && x.id !== agora.id && !x.apagado && !x.privado) for (const i of drvIdsEm(x.dados)) abertos.add(i); }
  for (const i of novos) if (!lib[i] || !abertos.has(i)) { delete lib[i]; alheios[i] = 1; }
}
/* uma vez só: os links das missões que já existiam e foram criadas por um administrador */
function drvLiberarAntigos() {
  if (db.drive && db.drive.liberadosEm) return;
  const adms = new Set(db.usuarios.filter(u => u.admin).map(u => u.id));
  db.drive = db.drive || {}; const lib = db.drive.liberados = db.drive.liberados || {};
  for (const k in db.itens) { const i = db.itens[k]; if (i.col === 'missoes' && !i.apagado && !i.privado && i.dados && adms.has(i.dados.criadaPor)) for (const f of drvIdsEm(i.dados)) lib[f] = 1; }
  db.drive.liberadosEm = new Date().toISOString(); gravar();
}
let drvNaEquipe = { seq: -1, ids: new Set() };
function drvLiberados() {
  if (drvNaEquipe.seq !== db.seq) {
    const lib = (db.drive && db.drive.liberados) || {}, ids = new Set();
    for (const k in db.itens) { const i = db.itens[k]; if (i.col === 'missoes' && !i.apagado && !i.privado) for (const f of drvIdsEm(i.dados)) if (lib[f]) ids.add(f); }
    drvNaEquipe = { seq: db.seq, ids };
  }
  return drvNaEquipe.ids;
}
const drvPais = new Map(); // id -> {pai, nome, em}
async function drvPaiDe(fid) {
  const c = drvPais.get(fid); if (c && Date.now() - c.em < 10 * 60e3) return c;
  const f = await drv('/drive/v3/files/' + encodeURIComponent(fid) + '?fields=name,parents&supportsAllDrives=true');
  if (drvPais.size > 5000) drvPais.clear();
  const r = { pai: (f.parents || [])[0] || '', nome: f.name, em: Date.now() }; drvPais.set(fid, r); return r;
}
/* sobe até a pasta de um cliente ou do Ora. Devolve o caminho do que pode aparecer; null = fora de tudo */
async function drvSubir(fid) {
  const donos = new Map(Object.entries(drvPastas()).map(([t, p]) => [p.id, t])), lib = drvLiberados(), caminho = [];
  let atual = fid, ate = -1;
  for (let n = 0; n < 20 && atual; n++) {
    if (donos.has(atual)) return { cliente: donos.get(atual), caminho };
    if (atual === db.drive.raiz) return { cliente: null, caminho };
    let p;
    try { p = await drvPaiDe(atual); } catch (e) { if (n && e.status === 404) break; throw e; }
    caminho.unshift({ id: atual, nome: p.nome });
    if (lib.has(atual)) ate = caminho.length;
    atual = p.pai;
  }
  return ate < 0 ? null : { cliente: null, solto: true, caminho: caminho.slice(caminho.length - ate) };
}
async function drvDentro(fid, u) {
  if (u.admin) return true;
  if (await drvSubir(fid)) return true;
  throw new Erro('Esse arquivo não está nas pastas dos clientes nem numa missão da equipe. Peça ao administrador para pôr o link na missão.', 403);
}
function drvIdOk(v) { if (!/^[\w-]{10,200}$/.test(String(v || ''))) throw new Erro('Arquivo inválido.'); return String(v); }
const drvMinis = new Map(); // id -> {link, em}
function drvResumo(f) {
  const at = f.shortcutDetails && f.shortcutDetails.targetId ? f.shortcutDetails : null, mime = at ? at.targetMimeType : f.mimeType, fid = at ? at.targetId : f.id;
  if (f.thumbnailLink) { if (drvMinis.size > 5000) drvMinis.clear(); drvMinis.set(fid, { link: f.thumbnailLink, em: Date.now() }); }
  if (!at && f.parents) drvPais.set(f.id, { pai: f.parents[0] || '', nome: f.name, em: Date.now() });
  return { id: fid, nome: f.name, mime, pasta: mime === DRV_PASTA, em: f.modifiedTime || null, tam: f.size ? Number(f.size) : null, link: at ? '' : f.webViewLink || '',
    por: f.lastModifyingUser ? (f.lastModifyingUser.me ? 'Você' : f.lastModifyingUser.displayName || '') : '', formatos: DRV_EXPORTA[mime] || [], google: /^application\/vnd\.google-apps\./.test(mime) && mime !== DRV_PASTA,
    mini: !!f.thumbnailLink, dur: f.videoMediaMetadata && Number(f.videoMediaMetadata.durationMillis) || null,
    previa: !!(DRV_EXPORTA[mime] || /^(application\/pdf|image\/(png|jpe?g|gif|webp)|text\/plain)$/.test(mime)) };
}
function nomeArquivoSeguro(n) { return String(n || 'arquivo').replace(/[\/\\:*?"<>|\u0000-\u001f]/g, ' ').trim().slice(0, 180) || 'arquivo'; }

app.get('/api/drive/estado', exigir, rota(async (req, res) => {
  const base = { configurado: driveConfigurado(), conectado: driveConectado(), admin: !!req.u.admin, retorno: req.u.admin ? retornoDrive(req) : undefined };
  if (!base.conectado) return res.json(Object.assign(base, { caiu: !!(db.drive && db.drive.caiu) }));
  if (!drvSobre.dados || Date.now() - drvSobre.em > 10 * 60e3) {
    try { const a = await drv('/drive/v3/about?fields=user(emailAddress,displayName),storageQuota(limit,usage)'); drvSobre = { em: Date.now(), dados: a }; } catch (e) { if (!driveConectado()) return res.json(Object.assign(base, { conectado: false, caiu: true })); }
  }
  const a = drvSobre.dados || {}, q = a.storageQuota || {};
  res.json(Object.assign(base, { email: (a.user && a.user.emailAddress) || db.drive.email || '', usado: q.usage ? Number(q.usage) : null, limite: q.limit ? Number(q.limit) : null,
    raiz: db.drive.raiz || null, pastas: Object.fromEntries(Object.entries(drvPastas()).map(([k, v]) => [k, { id: v.id, vinculada: !!v.vinculada }])) }));
}));
app.get('/api/drive/conectar', exigir, exigirAdmin, (req, res) => {
  if (!driveConfigurado()) return res.status(409).type('text').send('Faltam as variáveis GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET no Railway.');
  const st = crypto.randomBytes(18).toString('base64url');
  drvEstados.set(st, { uid: req.u.id, em: Date.now() });
  for (const [k, v] of drvEstados) if (Date.now() - v.em > 15 * 60e3) drvEstados.delete(k);
  const q = new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: retornoDrive(req), response_type: 'code', scope: DRV_ESCOPO, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state: st });
  res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q.toString());
});
app.get('/api/drive/retorno', rota(async (req, res) => {
  const u = usuarioDe(req), st = drvEstados.get(String(req.query.state || ''));
  const voltar = m => res.redirect('/?drive=' + encodeURIComponent(m));
  if (!u || !u.admin || !st || st.uid !== u.id || Date.now() - st.em > 15 * 60e3) return voltar('expirou');
  drvEstados.delete(String(req.query.state));
  if (req.query.error || !req.query.code) return voltar('recusado');
  const j = await drvTokenForm({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: retornoDrive(req) });
  if (!j.refresh_token) return voltar('semtoken');
  if (!String(j.scope || '').split(' ').includes(DRV_ESCOPO)) return voltar('escopo');
  db.drive = Object.assign(db.drive || {}, { refresh: drvCifrar(j.refresh_token), por: u.id, em: new Date().toISOString(), caiu: null });
  drvAcesso = { token: j.access_token, ate: Date.now() + (j.expires_in || 3600) * 1000 }; drvSobre = { em: 0, dados: null };
  try { const a = await drv('/drive/v3/about?fields=user(emailAddress)'); db.drive.email = a.user && a.user.emailAddress || ''; await drvRaiz(); } catch (e) { console.error('[drive]', e.message); }
  gravar(); voltar('ok');
}));
app.post('/api/drive/desconectar', exigir, exigirAdmin, rota(async (req, res) => {
  const t = db.drive && db.drive.refresh && drvDecifrar(db.drive.refresh);
  if (t) await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'token=' + encodeURIComponent(t) }).catch(() => {});
  if (db.drive) { db.drive.refresh = ''; db.drive.caiu = null; }
  drvAcesso = { token: '', ate: 0 }; drvSobre = { em: 0, dados: null }; gravar();
  res.json({ ok: true });
}));
async function drvFilhos(pasta) {
  const q = drvQ(pasta) + ' in parents and trashed = false', r = []; let pg = '';
  do {
    const l = await drv('/drive/v3/files?q=' + encodeURIComponent(q) + '&orderBy=' + encodeURIComponent('folder,modifiedTime desc') + '&pageSize=300&fields=' + encodeURIComponent('nextPageToken,files(' + DRV_CAMPOS + ')') + DRV_LISTA_PARAMS + (pg ? '&pageToken=' + encodeURIComponent(pg) : ''));
    r.push(...(l.files || [])); pg = l.nextPageToken || '';
  } while (pg && r.length < 3000);
  return r;
}
/* lista: ?cliente=<id> (cria a pasta do cliente se faltar), ?pasta=<id> (subpasta) ou nada (a pasta geral do Ora) */
app.get('/api/drive/arquivos', exigir, rota(async (req, res) => {
  let pasta;
  if (req.query.pasta) { pasta = drvIdOk(req.query.pasta); await drvDentro(pasta, req.u); }
  else if (req.query.cliente) pasta = await drvPastaCliente(String(req.query.cliente), req.u);
  else pasta = await drvRaiz();
  const [info, l, onde] = await Promise.all([
    drv('/drive/v3/files/' + encodeURIComponent(pasta) + '?fields=id,name,webViewLink,mimeType,parents&supportsAllDrives=true'),
    drvFilhos(pasta), drvSubir(pasta)
  ]);
  if (info.mimeType !== DRV_PASTA) throw new Erro('Esse link é de um arquivo, não de uma pasta.', 409);
  res.json({ pasta: { id: info.id, nome: info.name, link: info.webViewLink || '' }, cliente: req.query.cliente && !req.query.pasta ? String(req.query.cliente) : onde ? onde.cliente : null, solto: !onde || !!onde.solto,
    caminho: onde ? onde.caminho : [{ id: info.id, nome: info.name }], arquivos: l.map(drvResumo) });
}));
async function drvArquivo(fid, u) {
  const f = drvResumo(await drv('/drive/v3/files/' + encodeURIComponent(fid) + '?fields=' + encodeURIComponent(DRV_CAMPOS) + '&supportsAllDrives=true'));
  if (f.id !== fid) await drvDentro(f.id, u); // atalho: vale a permissão do arquivo de destino
  return f;
}
app.get('/api/drive/arquivo/:id', exigir, rota(async (req, res) => {
  const fid = drvIdOk(req.params.id); await drvDentro(fid, req.u);
  res.json({ arquivo: await drvArquivo(fid, req.u) });
}));
/* busca pelo nome, só dentro das pastas do Ora e dos clientes (para todos, inclusive o administrador) */
app.get('/api/drive/buscar', exigir, rota(async (req, res) => {
  const termo = texto(req.query.q, 100).trim(); if (termo.length < 2) return res.json({ arquivos: [] });
  const l = await drv('/drive/v3/files?q=' + encodeURIComponent('name contains ' + drvQ(termo) + ' and trashed = false') + '&pageSize=60&fields=' + encodeURIComponent('files(' + DRV_CAMPOS + ')') + DRV_LISTA_PARAMS);
  const r = await drvEmParalelo(l.files || [], 6, async f => { const x = drvResumo(f); try { const o = await drvSubir(f.id); return o && Object.assign(x, { cliente: o.cliente, onde: o.caminho.slice(0, -1).map(c => c.nome).join(' › ') }); } catch (e) { return null; } });
  res.json({ arquivos: r.filter(Boolean).slice(0, 40) });
}));
/* miniatura: a imagem que o próprio Drive já gerou (?g=1 = grande) */
const drvMiniCache = new Map(); let drvMiniPeso = 0;
app.get('/api/drive/mini/:id', exigir, rota(async (req, res) => {
  const fid = drvIdOk(req.params.id), larg = req.query.g ? 1600 : 480, k = fid + larg; await drvDentro(fid, req.u);
  let c = drvMiniCache.get(k);
  if (!c || Date.now() - c.em > 3600e3) {
    let m = drvMinis.get(fid); if (!m || Date.now() - m.em > 30 * 60e3) { await drvArquivo(fid, req.u); m = drvMinis.get(fid); }
    if (!m || !(/^https:\/\/([\w-]+\.)*(googleusercontent|google)\.com\//.test(m.link) || (DRV_TESTE && m.link.startsWith(DRV_API)))) throw new Erro('Sem miniatura.', 404);
    const r = await fetch(m.link.replace(/=s\d+(-[\w-]+)?$/, '') + '=s' + larg, { headers: { Authorization: 'Bearer ' + await drvToken() } });
    if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) { drvMinis.delete(fid); throw new Erro('Sem miniatura.', 404); }
    c = { em: Date.now(), tipo: r.headers.get('content-type'), corpo: Buffer.from(await r.arrayBuffer()) };
    if (!req.query.g) { drvMiniCache.delete(k); drvMiniCache.set(k, c); drvMiniPeso = 0; for (const v of drvMiniCache.values()) drvMiniPeso += v.corpo.length; while (drvMiniPeso > 24 * 1048576) { const [k0, v0] = drvMiniCache.entries().next().value; drvMiniPeso -= v0.corpo.length; drvMiniCache.delete(k0); } }
  }
  res.set('Content-Type', c.tipo); res.set('Content-Security-Policy', "sandbox; default-src 'none'"); res.set('Cache-Control', 'private, max-age=3600'); res.send(c.corpo);
}));
async function drvEntregar(req, res, inline) {
  const fid = drvIdOk(req.params.id); await drvDentro(fid, req.u);
  const f = await drv('/drive/v3/files/' + encodeURIComponent(fid) + '?fields=id,name,mimeType,size&supportsAllDrives=true');
  if (f.mimeType === DRV_PASTA) throw new Erro('Pastas não são baixadas uma a uma. Abra a pasta e baixe os arquivos.');
  const exporta = DRV_EXPORTA[f.mimeType];
  let fmt = String(req.query.fmt || (inline ? 'pdf' : exporta ? 'pdf' : 'original')).toLowerCase(), r, nome = nomeArquivoSeguro(f.name), tipo;
  if (exporta) {
    if (fmt === 'original' || !exporta.includes(fmt)) fmt = exporta[0];
    tipo = DRV_FORMATOS[fmt][0];
    r = await drv('/drive/v3/files/' + encodeURIComponent(fid) + '/export?mimeType=' + encodeURIComponent(tipo), { cru: true });
    if (!new RegExp('\\.' + DRV_FORMATOS[fmt][1] + '$', 'i').test(nome)) nome += '.' + DRV_FORMATOS[fmt][1];
  } else {
    if (/^application\/vnd\.google-apps\./.test(f.mimeType)) throw new Erro('Esse tipo de arquivo do Google só abre no Drive.');
    tipo = f.mimeType || 'application/octet-stream';
    const faixa = /^bytes=\d*-\d*$/.test(req.get('Range') || '') ? req.get('Range') : '';
    r = await drv('/drive/v3/files/' + encodeURIComponent(fid) + '?alt=media&supportsAllDrives=true', { cru: true, headers: faixa ? { Range: faixa } : {} });
    res.set('Accept-Ranges', 'bytes');
    if (r.status === 206) { res.status(206); res.set('Content-Range', r.headers.get('content-range') || ''); }
    if (inline && tipo === 'video/quicktime') tipo = 'video/mp4'; // o .mov do iPhone toca no navegador com este nome
  }
  const mostrar = inline && /^(application\/pdf|image\/(png|jpe?g|gif|webp)|video\/|audio\/|text\/plain)/.test(tipo);
  res.set('Content-Type', mostrar ? tipo : (inline ? 'application/octet-stream' : tipo));
  res.set('Content-Disposition', (mostrar ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(nome));
  if (tipo !== 'application/pdf') res.set('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
  res.set('Cache-Control', 'private, max-age=120');
  const tam = r.headers.get('content-length'); if (tam) res.set('Content-Length', tam);
  require('stream').pipeline(require('stream').Readable.fromWeb(r.body), res, () => {});
}
app.get('/api/drive/baixar/:id', exigir, rota((req, res) => drvEntregar(req, res, false)));
app.get('/api/drive/ver/:id', exigir, rota((req, res) => drvEntregar(req, res, true)));
app.post('/api/drive/novo', exigir, rota(async (req, res) => {
  const b = req.body || {}, mime = b.tipo === 'pasta' ? DRV_PASTA : DRV_NOVOS[b.tipo];
  if (!mime) throw new Erro('Tipo inválido.');
  const pasta = b.pasta ? drvIdOk(b.pasta) : b.cliente ? await drvPastaCliente(String(b.cliente), req.u) : await drvRaiz();
  if (b.pasta) await drvDentro(pasta, req.u);
  const nome = texto(b.nome, 200) || ({ documento: 'Documento sem título', planilha: 'Planilha sem título', apresentacao: 'Apresentação sem título', pasta: 'Nova pasta' })[b.tipo];
  const f = await drv('/drive/v3/files?supportsAllDrives=true&fields=' + encodeURIComponent(DRV_CAMPOS), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: nome, mimeType: mime, parents: [pasta] }) });
  res.json({ arquivo: drvResumo(f) });
}));
/* ---------- Enviar em partes (vídeo de vários GB, com andamento e retomada) ----------
 * O navegador manda pedaços de 8 MB e o Ora repassa cada um ao Google, sem guardar nada. */
const DRV_PEDACO = 8 * 1048576, DRV_MAIOR = 20 * 1024 ** 3;
const drvEnvios = new Map(), drvFila = new Map();
function drvUmPorVez(chave, fn) { const p = (drvFila.get(chave) || Promise.resolve()).catch(() => {}).then(fn); drvFila.set(chave, p); p.catch(() => {}).then(() => { if (drvFila.get(chave) === p) drvFila.delete(chave); }); return p; }
function drvMissao(mid, u) {
  const m = itensVisiveis('missoes', u).find(x => x && x.id === mid);
  if (!m) throw new Erro('Essa missão não está mais aqui.', 404);
  if (m.privada) throw new Erro('Missão pessoal não tem material nem entrega no Drive.');
  return m;
}
/* a entrega fica em [pasta do cliente] / Entregas / [data · missão]; a pasta nasce no primeiro envio */
function drvPastaEntrega(m, u) {
  return drvUmPorVez('entrega|' + m.id, async () => {
    db.drive.entregas = db.drive.entregas || {};
    const ja = db.drive.entregas[m.id];
    if (ja) { try { const f = await drv('/drive/v3/files/' + encodeURIComponent(ja) + '?fields=id,trashed&supportsAllDrives=true'); if (!f.trashed) return ja; } catch (e) { if (e.status !== 404) throw e; } }
    const tags = new Set(itensVisiveis('tags', u).map(t => t && t.id)), tid = (m.tags || []).find(t => tags.has(t));
    const base = tid ? await drvUmPorVez('cliente|' + tid, () => drvPastaCliente(tid, u)) : await drvRaiz();
    const ent = await drvUmPorVez('entregas|' + base, () => drvAcharOuCriarPasta('Entregas', base));
    const fid = await drvAcharOuCriarPasta((m.data || agoraNoFuso().data) + ' · ' + nomeArquivoSeguro(m.titulo).slice(0, 100), ent);
    db.drive.entregas[m.id] = fid; gravar(); return fid;
  });
}
app.post('/api/drive/envio', exigir, rota(async (req, res) => {
  const b = req.body || {}, tam = Number(b.tam);
  if (!Number.isInteger(tam) || tam < 1) throw new Erro('Esse arquivo está vazio.');
  if (tam > DRV_MAIOR) throw new Erro('O arquivo passa de 20 GB. Envie pelo Google Drive.');
  let pasta;
  if (b.missao) pasta = await drvPastaEntrega(drvMissao(String(b.missao), req.u), req.u);
  else if (b.pasta) { pasta = drvIdOk(b.pasta); await drvDentro(pasta, req.u); }
  else if (b.cliente) pasta = await drvPastaCliente(String(b.cliente), req.u);
  else pasta = await drvRaiz();
  const tipo = /^[\w.+-]+\/[\w.+-]+$/.test(b.tipo || '') ? b.tipo : 'application/octet-stream';
  const r = await drv('/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=' + encodeURIComponent(DRV_CAMPOS), { cru: true, method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': tipo, 'X-Upload-Content-Length': String(tam) }, body: JSON.stringify({ name: nomeArquivoSeguro(b.nome), parents: [pasta] }) });
  const url = r.headers.get('location'); if (!url) throw new Erro('O Google não abriu o envio. Tente de novo.', 502);
  for (const [k, v] of drvEnvios) if (Date.now() - v.em > 24 * 3600e3) drvEnvios.delete(k);
  const eid = crypto.randomBytes(18).toString('base64url');
  drvEnvios.set(eid, { uid: req.u.id, url, tam, recebido: 0, em: Date.now() });
  res.json({ envio: eid, pedaco: DRV_PEDACO, pasta });
}));
function drvEnvio(req) { const e = drvEnvios.get(req.params.id); if (!e || e.uid !== req.u.id) throw new Erro('O envio expirou. Ele recomeça do início.', 410); return e; }
async function drvPedaco(e, de, buf) {
  if (e.arquivo) return;
  const r = await fetch(e.url, { method: 'PUT', redirect: 'manual', headers: { 'Content-Range': buf ? 'bytes ' + de + '-' + (de + buf.length - 1) + '/' + e.tam : 'bytes */' + e.tam }, body: buf });
  if (r.status === 308) { const m = /-(\d+)$/.exec(r.headers.get('range') || ''); e.recebido = m ? Number(m[1]) + 1 : 0; await r.arrayBuffer(); return; }
  if (r.ok) { e.arquivo = drvResumo(await r.json()); e.recebido = e.tam; return; }
  if (r.status === 404 || r.status === 410) { drvEnvios.forEach((v, k) => { if (v === e) drvEnvios.delete(k); }); throw new Erro('O envio expirou. Ele recomeça do início.', 410); }
  await drvFalha(r);
}
app.put('/api/drive/envio/:id', exigir, express.raw({ type: () => true, limit: DRV_PEDACO + 1024 }), rota(async (req, res) => {
  const e = drvEnvio(req), de = Number(req.query.de);
  if (!Buffer.isBuffer(req.body) || !req.body.length || !Number.isInteger(de) || de < 0 || de + req.body.length > e.tam) throw new Erro('Pedaço inválido.');
  if (e.ocupado) throw new Erro('Esse arquivo já está sendo enviado.', 409);
  e.ocupado = true; try { await drvPedaco(e, de, req.body); } finally { e.ocupado = false; }
  res.json({ recebido: e.recebido, arquivo: e.arquivo || null });
}));
app.get('/api/drive/envio/:id', exigir, rota(async (req, res) => { const e = drvEnvio(req); if (!e.ocupado) await drvPedaco(e); res.json({ recebido: e.recebido, arquivo: e.arquivo || null }); }));
app.delete('/api/drive/envio/:id', exigir, rota(async (req, res) => { const e = drvEnvio(req); drvEnvios.delete(req.params.id); if (!e.arquivo) await fetch(e.url, { method: 'DELETE' }).catch(() => {}); res.json({ ok: true }); }));

/* ---------- O material e a entrega de uma missão ---------- */
app.get('/api/drive/missao/:id', exigir, rota(async (req, res) => {
  const m = drvMissao(req.params.id, req.u), subs = m.subs || [], anexos = (m.anexos || []).concat(...subs.map(s => s.anexos || []));
  const finais = new Set([...drvIdsEm([m.aprov && m.aprov.links, m.entrega]), ...anexos.filter(a => a.entrega && a.tipo === 'drive').map(a => String(a.id).slice(1))]);
  const nomes = new Map(anexos.filter(a => a.tipo === 'drive').map(a => [String(a.id).slice(1), a]));
  const ids = [...new Set([...drvIdsEm([anexos, m.descricao, m.comentarios, subs]), ...finais])].filter(i => i !== (db.drive.entregas || {})[m.id]).slice(0, 80);
  const doDrive = await drvEmParalelo(ids, 6, async fid => {
    const a = nomes.get(fid);
    try { await drvDentro(fid, req.u); const f = await drvArquivo(fid, req.u); if (f.pasta && a && a.nome && a.nome !== 'Link') f.nome = a.nome; return Object.assign(f, { final: finais.has(fid) }); }
    catch (e) { return { id: fid, nome: a ? a.nome : 'Link do Google Drive', mime: '', fora: true, link: a && /^https:\/\//i.test(a.url || '') ? a.url : 'https://drive.google.com/open?id=' + fid, final: finais.has(fid) }; }
  });
  const daqui = anexos.filter(a => a.tipo !== 'drive' && db.anexos[a.id]).map(a => ({ id: a.id, ora: true, nome: a.nome, mime: a.tipo, tam: a.tam || db.anexos[a.id].tam, em: db.anexos[a.id].em, final: !!a.entrega }));
  const todos = doDrive.concat(daqui);
  res.json({ material: todos.filter(x => !x.final), entrega: todos.filter(x => x.final), pastaEntrega: (db.drive.entregas || {})[m.id] || null });
}));

/* ---------- Baixar vários de uma vez: um .zip montado na hora, sem guardar nada no servidor ---------- */
const DRV_ZIP_MAX = (DRV_TESTE && Number(process.env.ORA_DRIVE_ZIP)) || 2 * 1024 ** 3, drvPacotes = new Map();
const ZIP_TABELA = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function zipCrc(buf, crc) { const z = require('zlib'); if (z.crc32) return z.crc32(buf, crc); let c = ~crc >>> 0; for (let i = 0; i < buf.length; i++) c = ZIP_TABELA[(c ^ buf[i]) & 255] ^ (c >>> 8); return ~c >>> 0; }
function zipData(iso) { const d = iso ? new Date(iso) : new Date(), a = Math.max(1980, d.getFullYear()); return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((a - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()]; }
/* os vídeos já vêm comprimidos: o conteúdo entra como está, em blocos "guardados" do deflate */
async function* zipar(itens) {
  const indice = [], falhas = []; let pos = 0;
  const fila = itens.slice(); let aviso = false;
  while (fila.length || (falhas.length && !aviso)) {
    if (!fila.length) { aviso = true; const txt = Buffer.from('Estes arquivos não entraram no download:\n\n' + falhas.join('\n') + '\n', 'utf8'); fila.push({ nome: 'NÃO BAIXADOS.txt', abrir: async () => [txt] }); }
    const it = fila.shift(); let corpo;
    try { corpo = await it.abrir(); } catch (e) { falhas.push('- ' + it.nome + ': ' + (e instanceof Erro ? e.message : 'não consegui abrir')); continue; }
    const nome = Buffer.from(it.nome, 'utf8'), [hora, data] = zipData(it.em), inicio = pos, cab = Buffer.alloc(30);
    cab.writeUInt32LE(0x04034b50, 0); cab.writeUInt16LE(20, 4); cab.writeUInt16LE(0x0808, 6); cab.writeUInt16LE(8, 8); cab.writeUInt16LE(hora, 10); cab.writeUInt16LE(data, 12); cab.writeUInt16LE(nome.length, 26);
    yield Buffer.concat([cab, nome]); pos += 30 + nome.length;
    let crc = 0, cru = 0, comp = 0;
    for await (const parte of corpo) {
      const b = Buffer.from(parte); crc = zipCrc(b, crc); cru += b.length;
      for (let o = 0; o < b.length; o += 65535) { const p = b.subarray(o, o + 65535), h = Buffer.alloc(5); h.writeUInt16LE(p.length, 1); h.writeUInt16LE(~p.length & 0xffff, 3); yield h; yield p; comp += 5 + p.length; }
    }
    const fim = Buffer.from([1, 0, 0, 0xff, 0xff]), desc = Buffer.alloc(16); comp += 5;
    desc.writeUInt32LE(0x08074b50, 0); desc.writeUInt32LE(crc >>> 0, 4); desc.writeUInt32LE(comp, 8); desc.writeUInt32LE(cru, 12);
    yield Buffer.concat([fim, desc]); pos += comp + 16;
    if (pos > 0xffffffff) throw new Error('zip maior que 4 GB');
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0808, 8); c.writeUInt16LE(8, 10); c.writeUInt16LE(hora, 12); c.writeUInt16LE(data, 14);
    c.writeUInt32LE(crc >>> 0, 16); c.writeUInt32LE(comp, 20); c.writeUInt32LE(cru, 24); c.writeUInt16LE(nome.length, 28); c.writeUInt32LE(inicio, 42);
    indice.push(Buffer.concat([c, nome]));
  }
  const ind = Buffer.concat(indice), fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(indice.length, 8); fim.writeUInt16LE(indice.length, 10); fim.writeUInt32LE(ind.length, 12); fim.writeUInt32LE(pos, 16);
  yield ind; yield fim;
}
function zipNome(n) { n = nomeArquivoSeguro(n); return /^\.+$/.test(n) ? '_' : n; }
app.post('/api/drive/pacote', exigir, rota(async (req, res) => {
  const b = req.body || {}, ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(String))] : [], itens = [], usados = new Set(); let total = 0;
  if (ids.length > 1000) throw new Erro('São mais de 1.000 arquivos. Baixe uma pasta de cada vez.');
  const por = (dir, nome, x) => {
    const p = /^(.*?)(\.[^.]{1,8})?$/s.exec(zipNome(nome)); let n = dir + p[1] + (p[2] || ''), k = 2;
    while (usados.has(n.toLowerCase())) n = dir + p[1] + ' (' + (k++) + ')' + (p[2] || '');
    usados.add(n.toLowerCase()); total += x.tam || 0; itens.push(Object.assign(x, { nome: n }));
    if (itens.length > 1000) throw new Erro('São mais de 1.000 arquivos. Baixe uma pasta de cada vez.');
  };
  const doDrive = async (f, dir, fundo) => {
    if (f.pasta) { if (fundo > 8) return; for (const x of await drvFilhos(f.id)) { const r = drvResumo(x); if (x.shortcutDetails) { try { await drvDentro(r.id, req.u); } catch (e) { continue; } } await doDrive(r, dir + zipNome(f.nome) + '/', fundo + 1); } return; }
    const fmt = f.google ? ({ 'application/vnd.google-apps.document': 'docx', 'application/vnd.google-apps.spreadsheet': 'xlsx', 'application/vnd.google-apps.presentation': 'pptx', 'application/vnd.google-apps.drawing': 'pdf' })[f.mime] : null;
    if (f.google && !fmt) return; // formulário, site: não têm arquivo para baixar
    por(dir, fmt ? f.nome + '.' + fmt : f.nome, { id: f.id, em: f.em, tam: f.tam, abrir: async () => require('stream').Readable.fromWeb((await drv('/drive/v3/files/' + encodeURIComponent(f.id) + (fmt ? '/export?mimeType=' + encodeURIComponent(DRV_FORMATOS[fmt][0]) : '?alt=media&supportsAllDrives=true'), { cru: true })).body) });
  };
  const achados = await drvEmParalelo(ids, 8, async i => {
    if (/^a[\w-]+$/.test(i) && db.anexos[i]) return { ora: i };
    const fid = drvIdOk(i); await drvDentro(fid, req.u); return drvArquivo(fid, req.u);
  });
  for (const f of achados) {
    if (f.ora) { const a = db.anexos[f.ora], arq = path.join(ANEXOS, f.ora); if (fs.existsSync(arq)) por('', a.nome, { em: a.em, tam: a.tam, abrir: async () => fs.createReadStream(arq) }); continue; }
    await doDrive(f, '', 0);
  }
  if (!itens.length) throw new Erro('Não há nada para baixar aí.');
  for (const [k, v] of drvPacotes) if (Date.now() - v.em > 10 * 60e3) drvPacotes.delete(k);
  /* até 2 GB por .zip; passou disso, vira mais de um. Arquivo sozinho maior que isso vem direto, sem .zip */
  const partes = [], nome = zipNome(b.nome || 'Arquivos'); let grupo = [], soma = 0;
  const fechar = () => { if (grupo.length) { const k = crypto.randomBytes(18).toString('base64url'), p = { uid: req.u.id, itens: grupo, em: Date.now() }; drvPacotes.set(k, p); partes.push({ url: '/api/drive/pacote/' + k, p }); } grupo = []; soma = 0; };
  for (const x of itens) {
    if (x.id && x.tam > DRV_ZIP_MAX) { partes.push({ url: '/api/drive/baixar/' + encodeURIComponent(x.id), nome: x.nome.split('/').pop() }); continue; }
    if (soma + (x.tam || 0) > DRV_ZIP_MAX) fechar();
    grupo.push(x); soma += x.tam || 0;
  }
  fechar();
  const zips = partes.filter(x => x.p); zips.forEach((x, k) => { x.nome = x.p.nome = nome + (zips.length > 1 ? ' ' + (k + 1) + ' de ' + zips.length : '') + '.zip'; });
  res.json({ partes: partes.map(x => ({ url: x.url, nome: x.nome })), arquivos: itens.length, tam: total });
}));
app.get('/api/drive/pacote/:t', exigir, rota((req, res) => {
  const p = drvPacotes.get(req.params.t); if (!p || p.uid !== req.u.id) throw new Erro('Esse download expirou. Peça de novo.', 410);
  res.set('Content-Type', 'application/zip'); res.set('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(p.nome)); res.set('Cache-Control', 'no-store');
  require('stream').pipeline(require('stream').Readable.from(zipar(p.itens)), res, e => { if (e && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('[drive] zip: ' + e.message); });
}));
/* pasta pelo caminho, sem depender de acento, maiúscula ou espaço sobrando */
async function drvPorCaminho(nomes) {
  let pai = 'root', f = null;
  for (const n of nomes) {
    const q = drvQ(pai) + ' in parents and mimeType = ' + drvQ(DRV_PASTA) + ' and trashed = false';
    const l = await drv('/drive/v3/files?q=' + encodeURIComponent(q) + '&pageSize=1000&fields=files(id,name)' + DRV_LISTA_PARAMS);
    f = (l.files || []).find(x => normNome(x.name) === normNome(n));
    if (!f) throw new Erro('Não achei a pasta "' + n + '" no Drive.', 404);
    pai = f.id;
  }
  return { id: f.id, nome: f.name };
}
app.post('/api/drive/ligar-pasta', exigir, exigirAdmin, rota(async (req, res) => {
  const b = req.body || {}, t = itensVisiveis('tags', req.u).find(x => x && x.id === b.cliente);
  if (!t) throw new Erro('Cliente não encontrado.', 404);
  if (!b.url) { delete drvPastas()[t.id]; gravar(); return res.json({ ok: true }); }
  const m = /folders\/([\w-]{10,})/.exec(String(b.url)) || /[?&]id=([\w-]{10,})/.exec(String(b.url)) || /^([\w-]{10,})$/.exec(String(b.url).trim());
  if (!m) throw new Erro('Cole o link de uma pasta do Google Drive (drive.google.com/drive/folders/...).');
  const f = await drv('/drive/v3/files/' + encodeURIComponent(m[1]) + '?fields=id,name,mimeType,trashed&supportsAllDrives=true');
  if (f.mimeType !== DRV_PASTA || f.trashed) throw new Erro('Esse link não é de uma pasta.');
  const antiga = drvPastas()[t.id];
  drvPastas()[t.id] = { id: f.id, vinculada: true }; drvPais.clear(); gravar();
  await drvTirarPastaVazia(antiga, f.id);
  res.json({ ok: true, pasta: { id: f.id, nome: f.name } });
}));
/* achar no Drive as pastas que já existem para cada cliente (pelo nome) */
const DRV_PALAVRAS_FORA = new Set(['dra', 'dr', 'doutora', 'doutor', 'clinica', 'cliente', 'dos', 'das', 'de', 'da', 'do', 'e', 'the']);
function drvPalavras(nome) {
  const orig = String(nome || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return orig.map(w => ({ o: w, n: normNome(w) })).filter(w => w.n.length >= 3 && !DRV_PALAVRAS_FORA.has(w.n));
}
function drvNomeLimpo(nome) { return drvPalavras(nome).map(w => w.n).join(' '); }
async function drvEmParalelo(lista, n, fn) { const r = new Array(lista.length); let i = 0; await Promise.all(Array.from({ length: Math.min(n, lista.length) }, async () => { while (i < lista.length) { const k = i++; r[k] = await fn(lista[k]); } })); return r; }
const drvNomesPai = new Map();
async function drvNomePai(pid) {
  if (!pid) return '';
  if (drvNomesPai.has(pid)) return drvNomesPai.get(pid);
  let nome = '';
  try { const f = await drv('/drive/v3/files/' + encodeURIComponent(pid) + '?fields=name,parents&supportsAllDrives=true'); nome = f.parents && f.parents.length ? f.name : 'Meu Drive'; } catch (e) { nome = ''; }
  drvNomesPai.set(pid, nome); return nome;
}
async function drvSugestoes(t, fora) {
  const ws = drvPalavras(t.nome); if (!ws.length) return [];
  const chave = ws.slice().sort((a, b) => b.n.length - a.n.length)[0], termos = [...new Set([chave.o, chave.n])];
  const q = 'mimeType = ' + drvQ(DRV_PASTA) + ' and trashed = false and (' + termos.map(x => 'name contains ' + drvQ(x)).join(' or ') + ')';
  const l = await drv('/drive/v3/files?q=' + encodeURIComponent(q) + '&pageSize=40&orderBy=' + encodeURIComponent('modifiedTime desc') + '&corpora=allDrives&fields=' + encodeURIComponent('files(id,name,parents,modifiedTime)') + DRV_LISTA_PARAMS);
  const alvo = ws.map(w => w.n).join(' ');
  const cands = (l.files || []).filter(f => !fora.has(f.id) && !(f.parents || []).some(p => fora.has(p))).map(f => {
    const nl = drvNomeLimpo(f.name), todas = ws.every(w => normNome(f.name).includes(w.n));
    const extra = nl.split(' ').filter(x => x && !ws.some(w => w.n === x)).length;
    return { id: f.id, nome: f.name, em: f.modifiedTime || null, paiId: (f.parents || [])[0] || '', nota: nl === alvo ? 3 : todas ? 2 : 1, extra };
  }).filter(c => c.nota >= (ws.length > 1 ? 2 : 1)).sort((a, b) => (b.nota - a.nota) || (a.extra - b.extra) || String(b.em).localeCompare(String(a.em))).slice(0, 6);
  await Promise.all(cands.map(async c => { c.pai = await drvNomePai(c.paiId); delete c.paiId; }));
  const p0 = cands[0], p1 = cands[1];
  return cands.map((c, i) => Object.assign(c, { forte: i === 0 && (c.nota === 3 || (c.nota === 2 && (!p1 || p1.nota < 2 || p1.extra > p0.extra))) }));
}
/* ao ligar uma pasta existente, a pasta vazia que o Ora criou para o cliente vai para a lixeira do Drive */
async function drvTirarPastaVazia(antiga, nova) {
  if (!antiga || antiga.vinculada || !antiga.id || antiga.id === nova) return false;
  try {
    const l = await drv('/drive/v3/files?q=' + encodeURIComponent(drvQ(antiga.id) + ' in parents and trashed = false') + '&pageSize=1&fields=files(id)' + DRV_LISTA_PARAMS);
    if (l.files && l.files.length) return false;
    await drv('/drive/v3/files/' + encodeURIComponent(antiga.id) + '?supportsAllDrives=true&fields=id', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
    return true;
  } catch (e) { return false; }
}
app.get('/api/drive/sugestoes', exigir, exigirAdmin, rota(async (req, res) => {
  const raiz = await drvRaiz(), ps = drvPastas();
  const fora = new Set([raiz].concat(Object.values(ps).filter(p => !p.vinculada).map(p => p.id)).filter(Boolean));
  const tags = itensVisiveis('tags', req.u).filter(t => t && t.id && t.nome && !(ps[t.id] && ps[t.id].vinculada));
  const r = await drvEmParalelo(tags, 4, async t => { try { return { cliente: t.id, nome: t.nome, candidatos: await drvSugestoes(t, fora) }; } catch (e) { return { cliente: t.id, nome: t.nome, candidatos: [], erro: e.message }; } });
  res.json({ clientes: r.sort((a, b) => a.nome.localeCompare(b.nome, 'pt')) });
}));
app.post('/api/drive/ligar-varias', exigir, exigirAdmin, rota(async (req, res) => {
  const pares = Array.isArray(req.body && req.body.pares) ? req.body.pares.slice(0, 300) : [];
  const tags = new Map(itensVisiveis('tags', req.u).filter(t => t && t.id).map(t => [t.id, t]));
  const ok = [], falhas = [];
  await drvEmParalelo(pares, 4, async p => {
    const t = tags.get(p && p.cliente);
    if (!t) return;
    try {
      const v = String(p.pasta || ''), mm = /folders\/([\w-]{10,})/.exec(v) || /[?&]id=([\w-]{10,})/.exec(v) || /^([\w-]{10,})$/.exec(v.trim());
      if (!mm) throw new Erro('link de pasta inválido');
      const f = await drv('/drive/v3/files/' + encodeURIComponent(mm[1]) + '?fields=id,name,mimeType,trashed&supportsAllDrives=true');
      if (f.mimeType !== DRV_PASTA || f.trashed) throw new Erro('não é uma pasta');
      const antiga = drvPastas()[t.id];
      drvPastas()[t.id] = { id: f.id, vinculada: true };
      await drvTirarPastaVazia(antiga, f.id);
      ok.push(t.id);
    } catch (e) { falhas.push(t.nome + ' (' + e.message + ')'); }
  });
  drvPais.clear(); gravar();
  res.json({ ligadas: ok.length, falhas, pastas: Object.fromEntries(Object.entries(drvPastas()).map(([k, v]) => [k, { id: v.id, vinculada: !!v.vinculada }])) });
}));

app.use((req, res) => res.status(404).type('text').send('Página não encontrada.'));
/* Senha esquecida do administrador: com ORA_SENHA_TEMPORARIA no Railway, ele entra com ela uma vez e cria a nova.
   Cada valor só é aplicado uma vez; depois de entrar, apague a variável. */
(function senhaTemporaria() {
  const t = process.env.ORA_SENHA_TEMPORARIA; if (!t) return;
  const marca = crypto.createHash('sha256').update(t).digest('hex');
  if (db.senhaTemporariaAplicada === marca) { console.log('Senha temporária já usada antes; apague ORA_SENHA_TEMPORARIA do Railway.'); return; }
  const adm = db.usuarios.find(u => u.admin); if (!adm) return;
  try { porSenha(adm, t, true); } catch (e) { console.error('ORA_SENHA_TEMPORARIA inválida:', e.message); return; }
  for (const s in db.sessoes) if (db.sessoes[s].uid === adm.id) delete db.sessoes[s];
  db.senhaTemporariaAplicada = marca; gravarAgora();
  console.log('Senha temporária aplicada à conta do administrador "' + adm.nome + '".');
})();
app.listen(PORTA, () => {
  backupDiario(); drvLiberarAntigos();
  avisos.iniciar().catch(e => console.error('[avisos] desligados: ' + e.message));
  if (!dadosPersistentes()) console.warn('[dados] ATENÇÃO: os dados estão em ' + DADOS + ', fora de um volume. Eles serão apagados na próxima atualização. Crie um Volume no Railway com Mount path /data.');
  console.log('Ora et Labora rodando na porta ' + PORTA + ' · dados em ' + DADOS + ' · WhatsApp: ' + (provedor() || 'não configurado') + ' · transcrição: ' + (process.env.GROQ_API_KEY ? 'Groq' : 'desligada') + ' · demandas: ' + (process.env.ANTHROPIC_API_KEY ? 'Claude' : 'desligado'));
});
