'use strict';
/*
 * Avisos no aparelho (Web Push), dez/2026. Dois tipos nesta fase:
 *   aprovar: uma entrega passou a esperar a aprovação da pessoa;
 *   ajustes: pediram ajustes numa missão da pessoa.
 * O servidor compara a missão antes e depois de cada gravação (tela e porta do JARVIS passam por mudou()).
 * Os aparelhos, a fila do silêncio e as chaves ficam em arquivos próprios, fora do ora.json: nada disso vai
 * para /api/sync, /diagnostico, porta do JARVIS ou log.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TIPOS = ['aprovar', 'ajustes'];
const IDIOMAS = ['pt', 'en', 'es', 'la'];
const MAX_APARELHOS = 6;      // por pessoa; passou disso, sai o que está há mais tempo sem abrir
const MAX_VISTOS = 3000;      // entregas já avisadas que ele lembra, para nunca repetir
const TENTAR_DE_NOVO = [5000, 30000];
/* Só endereços de serviços de push conhecidos (Apple, Google, Mozilla e Microsoft): o servidor nunca
   chama um endereço qualquer que o navegador mandar. */
const SERVICOS = ['push.apple.com', 'fcm.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com'];

function enderecoOk(endereco, teste) {
  if (typeof endereco !== 'string' || endereco.length > 1500) return false;
  let u; try { u = new URL(endereco); } catch (e) { return false; }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  if (teste && u.hostname === '127.0.0.1') return true;
  return !u.port && SERVICOS.some(s => u.hostname === s || u.hostname.endsWith('.' + s));
}
function chavesOk(k) {
  if (!k || typeof k.p256dh !== 'string' || typeof k.auth !== 'string') return false;
  try {
    const p = Buffer.from(k.p256dh, 'base64url'), a = Buffer.from(k.auth, 'base64url');
    if (p.length !== 65 || p[0] !== 4 || a.length !== 16) return false;
    const e = crypto.createECDH('prime256v1'); e.generateKeys(); e.computeSecret(p); return true;   // ponto fora da curva dá erro
  } catch (e) { return false; }
}

/* o: { pasta, persistente(), db(), relogio() → {data, hora}, liberado(u), assunto, teste } */
module.exports = function criarAvisos(o) {
  const ARQ = path.join(o.pasta, 'avisos.json'), ARQ_CHAVES = path.join(o.pasta, 'avisos-chaves.json');
  let dados = { aparelhos: [], fila: [], vistos: [] }, webpush = null, chaves = null, motivo = 'iniciando', timer = null;
  const testes = new Map();

  function gravar() {
    try { const tmp = ARQ + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(dados), { mode: 0o600 }); fs.renameSync(tmp, ARQ); }
    catch (e) { console.error('[avisos] não consegui gravar: ' + e.code); }
  }
  function ler() {
    if (!fs.existsSync(ARQ)) return;
    try { const d = JSON.parse(fs.readFileSync(ARQ, 'utf8')); for (const k in dados) if (Array.isArray(d[k])) dados[k] = d[k]; }
    catch (e) { console.error('[avisos] arquivo ilegível, guardado à parte; cada pessoa precisa ligar os avisos de novo.'); try { fs.renameSync(ARQ, ARQ + '.ilegivel'); } catch (e2) {} }
  }
  /* VAPID: a variável de ambiente manda; sem ela, o par criado na primeira vez e guardado no volume */
  function lerChaves() {
    if (process.env.VAPID_PUBLICA && process.env.VAPID_PRIVADA) return { publicKey: process.env.VAPID_PUBLICA.trim(), privateKey: process.env.VAPID_PRIVADA.trim() };
    if (fs.existsSync(ARQ_CHAVES)) return JSON.parse(fs.readFileSync(ARQ_CHAVES, 'utf8'));   // ilegível: para aqui, nunca cria outro par por cima
    const novas = webpush.generateVAPIDKeys();
    fs.writeFileSync(ARQ_CHAVES, JSON.stringify(novas), { mode: 0o600, flag: 'wx' });
    return novas;
  }
  async function iniciar() {
    if (!o.persistente()) { motivo = 'disco'; return; }
    ler();
    try { const m = await import('web-push'); webpush = m.default || m; } catch (e) { motivo = 'biblioteca'; console.error('[avisos] desligados: a biblioteca web-push não carregou.'); return; }
    try { const c = lerChaves(); webpush.setVapidDetails(o.assunto, c.publicKey, c.privateKey); chaves = c; motivo = ''; }
    catch (e) { motivo = 'chaves'; console.error('[avisos] desligados: as chaves VAPID não puderam ser lidas ou criadas.'); return; }
    timer = setInterval(() => { try { fimDoSilencio(); } catch (e) { console.error('[avisos] resumo: ' + e.message); } }, o.teste ? 250 : 30000);
    timer.unref();
  }

  /* ---------- Quem espera o quê ---------- */
  function pessoa(id) { return o.db().usuarios.find(u => u.id === id) || null; }
  /* a situação de uma missão gravada: {tipo, para, em, titulo} ou null. Missão privada nunca entra. */
  function situacao(item) {
    const m = item && !item.apagado && !item.privado && item.dados;
    if (!m || m.privada || m.feita || !m.aprov || !m.aprovador || m.aprovador === m.resp) return null;
    if (m.aprov.estado === 'aguardando') return { tipo: 'aprovar', para: m.aprovador, em: String(m.aprov.em || '').slice(0, 40), titulo: m.titulo };
    if (m.aprov.estado === 'ajustes' && m.resp) return { tipo: 'ajustes', para: m.resp, em: String(m.aprov.em || '').slice(0, 40), titulo: m.titulo };
    return null;
  }
  function pendentes(uid, tipos) {
    let n = 0; const itens = o.db().itens;
    for (const k in itens) if (itens[k].col === 'missoes') { const s = situacao(itens[k]); if (s && s.para === uid && tipos.includes(s.tipo)) n++; }
    return n;
  }
  function silencio() {
    const { data, hora } = o.relogio(), h = Number(hora.slice(0, 2));
    return h >= 21 || h < 5 || new Date(data + 'T00:00:00Z').getUTCDay() === 0;
  }

  /* ---------- Textos: só o título da missão e quem agiu ---------- */
  const T = {
    aprovar: { pt: ['Para aprovar', (q, t) => q + ' enviou “' + t + '”.'], en: ['To approve', (q, t) => q + ' sent “' + t + '”.'], es: ['Por aprobar', (q, t) => q + ' envió “' + t + '”.'], la: ['Probanda', (q, t) => q + ' misit “' + t + '”.'] },
    ajustes: { pt: ['Ajustes pedidos', (q, t) => q + ' pediu ajustes em “' + t + '”.'], en: ['Changes requested', (q, t) => q + ' asked for changes in “' + t + '”.'], es: ['Ajustes pedidos', (q, t) => q + ' pidió ajustes en “' + t + '”.'], la: ['Emendanda', (q, t) => q + ' emendationes petit in “' + t + '”.'] },
    teste: { pt: ['Avisos ligados', 'Este aparelho vai receber os avisos do Ora et Labora.'], en: ['Notifications on', 'This device will receive notifications.'], es: ['Avisos activados', 'Este dispositivo recibirá los avisos.'], la: ['Nuntii accensi', 'Hoc instrumentum nuntios accipiet.'] },
    resumo: {
      pt: (a, j) => [a && a + (a === 1 ? ' entrega para aprovar' : ' entregas para aprovar'), j && j + (j === 1 ? ' ajuste pedido' : ' ajustes pedidos')].filter(Boolean).join(' e '),
      en: (a, j) => [a && a + ' to approve', j && j + (j === 1 ? ' change requested' : ' changes requested')].filter(Boolean).join(' and '),
      es: (a, j) => [a && a + (a === 1 ? ' entrega por aprobar' : ' entregas por aprobar'), j && j + (j === 1 ? ' ajuste pedido' : ' ajustes pedidos')].filter(Boolean).join(' y '),
      la: (a, j) => [a && a + ' probanda', j && j + ' emendanda'].filter(Boolean).join(' et ')
    },
    mais: { pt: n => 'e mais ' + n, en: n => 'and ' + n + ' more', es: n => 'y ' + n + ' más', la: n => 'et alia ' + n }
  };
  function curto(t) { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > 140 ? t.slice(0, 139) + '…' : t; }
  function mensagem(ev, lang) {
    const t = T[ev.tipo][lang];
    return { titulo: t[0], corpo: t[1](curto(ev.por), curto(ev.titulo)), missao: ev.missao, tipo: ev.tipo, marca: 'ora-' + ev.missao };
  }
  function resumo(l, lang) {
    if (l.length === 1) return mensagem(l[0], lang);
    const nomes = l.slice(0, 3).map(e => '“' + curto(e.titulo).slice(0, 80) + '”').join(', ');
    return { titulo: T.resumo[lang](l.filter(e => e.tipo === 'aprovar').length, l.filter(e => e.tipo === 'ajustes').length), corpo: nomes + (l.length > 3 ? ' ' + T.mais[lang](l.length - 3) : '') + '.', missao: '', marca: 'ora-resumo' };
  }

  /* ---------- Envio: sempre fora do pedido de quem gravou ---------- */
  function apagar(ap) { const n = dados.aparelhos.length; dados.aparelhos = dados.aparelhos.filter(x => x !== ap); if (dados.aparelhos.length !== n) gravar(); }
  async function enviar(ap, msg, tentativa) {
    if (!chaves || !dados.aparelhos.includes(ap)) return false;
    const corpo = JSON.stringify(Object.assign({}, msg, { selo: pendentes(ap.uid, ap.tipos) }));
    try {
      await webpush.sendNotification({ endpoint: ap.endereco, keys: ap.chaves }, corpo, { TTL: 86400, urgency: 'high', timeout: 10000, topic: crypto.createHash('sha256').update(msg.marca).digest('base64url').slice(0, 32) });
      return true;
    } catch (e) {
      const s = e && e.statusCode;   // nunca registre o erro inteiro: ele traz o endereço do aparelho
      if (s === 404 || s === 410) { apagar(ap); return false; }
      const vezes = tentativa || 0;
      if ((!s || s === 429 || s >= 500) && msg.tipo !== 'teste' && vezes < TENTAR_DE_NOVO.length) { setTimeout(() => { enviar(ap, msg, vezes + 1); }, o.teste ? 200 : TENTAR_DE_NOVO[vezes]).unref(); return false; }
      console.error('[avisos] um envio falhou (' + (s || 'sem resposta') + ').');
      return false;
    }
  }
  function aparelhosDe(uid) { const u = pessoa(uid); return u && o.liberado(u) ? dados.aparelhos.filter(a => a.uid === uid) : []; }

  /* ---------- A passagem de estado ---------- */
  function mudou(antes, depois, quem) {
    try {
      if (!chaves || !depois || depois.col !== 'missoes') return;
      const a = situacao(antes), d = situacao(depois);
      if (!d || (a && a.tipo === d.tipo)) return;
      const marca = depois.id + '|' + d.tipo + '|' + d.em;
      if (dados.vistos.includes(marca)) return;   // uma cópia atrasada da tela pode "voltar" ao mesmo estado: não é entrega nova
      dados.vistos.push(marca); if (dados.vistos.length > MAX_VISTOS) dados.vistos = dados.vistos.slice(-MAX_VISTOS);
      if (d.para !== quem.id && aparelhosDe(d.para).some(x => x.tipos.includes(d.tipo))) {
        const ev = { para: d.para, missao: depois.id, tipo: d.tipo, titulo: curto(d.titulo), por: quem.nome };
        if (silencio()) { dados.fila = dados.fila.filter(f => f.missao !== ev.missao || f.para !== ev.para); dados.fila.push(ev); }
        else setImmediate(() => { aparelhosDe(ev.para).filter(x => x.tipos.includes(ev.tipo)).forEach(ap => { enviar(ap, mensagem(ev, ap.idioma)); }); });
      }
      gravar();
    } catch (e) { console.error('[avisos] ' + e.message); }   // aviso nunca derruba a gravação de uma missão
  }
  /* fim do silêncio: um aviso só por aparelho, com o que ainda estiver esperando a pessoa */
  function fimDoSilencio() {
    if (!chaves || !dados.fila.length || silencio()) return;
    const fila = dados.fila, itens = o.db().itens; dados.fila = []; gravar();   // sai da fila antes de enviar: reinício no meio não repete
    const vivos = fila.map(f => { const s = situacao(itens['missoes|' + f.missao]); return s && s.tipo === f.tipo && s.para === f.para ? Object.assign({}, f, { titulo: curto(s.titulo) }) : null; }).filter(Boolean);
    new Set(vivos.map(f => f.para)).forEach(uid => aparelhosDe(uid).forEach(ap => {
      const l = vivos.filter(f => f.para === uid && ap.tipos.includes(f.tipo));
      if (l.length) enviar(ap, resumo(l, ap.idioma));
    }));
  }

  /* ---------- Aparelhos ---------- */
  function achar(uid, endereco) { return dados.aparelhos.find(a => a.uid === uid && a.endereco === endereco) || null; }
  function estado(u, endereco) {
    const ap = typeof endereco === 'string' ? achar(u.id, endereco) : null;
    return { disponivel: !!chaves, motivo, chave: chaves ? chaves.publicKey : null, aparelho: ap ? { tipos: ap.tipos } : null };
  }
  function ligar(u, b, sessao) {
    if (!chaves) return 'Os avisos não estão disponíveis neste servidor.';
    const i = b.inscricao || {};
    if (!enderecoOk(i.endpoint, o.teste) || !chavesOk(i.keys)) return 'Este navegador usa um serviço de avisos que o Ora não reconhece.';
    const antigo = achar(u.id, i.endpoint);
    const tipos = Array.isArray(b.tipos) ? TIPOS.filter(t => b.tipos.includes(t)) : antigo ? antigo.tipos : TIPOS.slice();
    const novo = { uid: u.id, endereco: i.endpoint, chaves: { p256dh: i.keys.p256dh, auth: i.keys.auth }, tipos, idioma: IDIOMAS.includes(b.idioma) ? b.idioma : 'pt', sessao, visto: Date.now() };
    const meus = dados.aparelhos.filter(a => a.uid === u.id && a.endereco !== i.endpoint).sort((x, y) => y.visto - x.visto).slice(0, MAX_APARELHOS - 1);
    dados.aparelhos = dados.aparelhos.filter(a => a.uid !== u.id && a.endereco !== i.endpoint).concat(meus, novo);   // o mesmo aparelho nunca fica com duas pessoas
    gravar(); return null;
  }
  function tirar(f) {
    const n = dados.aparelhos.length; dados.aparelhos = dados.aparelhos.filter(a => !f(a));
    if (dados.aparelhos.length !== n) gravar();
  }
  async function testar(u, endereco) {
    const ap = achar(u.id, endereco); if (!ap) return 'Ligue os avisos neste aparelho primeiro.';
    const agora = Date.now(), l = (testes.get(u.id) || []).filter(t => agora - t < 10 * 60e3);
    if (l.length >= 5) return 'Muitos testes seguidos. Espere alguns minutos.';
    l.push(agora); testes.set(u.id, l);
    const t = T.teste[ap.idioma];
    return await enviar(ap, { titulo: t[0], corpo: t[1], missao: '', tipo: 'teste', marca: 'ora-teste' }) ? null : 'O serviço de avisos não aceitou o envio. Desligue e ligue os avisos de novo neste aparelho.';
  }

  return {
    iniciar, mudou, estado, ligar, testar,
    desligar: (u, endereco) => tirar(a => a.uid === u.id && a.endereco === endereco),
    sairDaSessao: sessao => tirar(a => a.sessao === sessao),
    removerPessoa: uid => { dados.fila = dados.fila.filter(f => f.para !== uid); tirar(a => a.uid === uid); }
  };
};
