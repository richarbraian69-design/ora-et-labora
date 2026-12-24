/* movimento.js · kit de movimento dos apps do Richar (par do movimento.css).
   JS puro, sem dependências e sem build. Nada roda sozinho: cada peça é uma função em
   window.Mov que recebe o elemento. Com "reduzir movimento" ligado, tudo só aparece.
   Como chamar cada peça: LEIA-ME.md, seção "Kit de movimento". */
(function (G) {
  'use strict';
  const doc = G.document;
  const calmo = () => !!(G.matchMedia && G.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const $ = (s, r = doc) => r.querySelector(s);
  const $$ = (s, r = doc) => [...r.querySelectorAll(s)];
  const cria = (tag, cls, html) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const quadro = f => requestAnimationFrame(() => requestAnimationFrame(f));
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // dá posição ao elemento só se ele não tiver nenhuma (para não quebrar o layout do app)
  const posiciona = el => { if (getComputedStyle(el).position === 'static') { el.style.position = 'relative'; return () => { el.style.position = ''; }; } return () => {}; };
  let conta = 0;

  /* 19 · mola para arrastos: anima um número com física de mola, interrompível (.parar()) */
  function mola({ de = 0, para = 1, velocidade = 0, rigidez = 170, amortecimento = 26, massa = 1, aoMudar, aoFim } = {}) {
    if (calmo()) { aoMudar && aoMudar(para); aoFim && aoFim(); return { parar() {} }; }
    let x = de, v = velocidade, t0 = null, id;
    const tol = Math.max(1e-3, Math.abs(para - de) * 5e-4);
    const passo = t => {
      const dt = Math.min(0.032, t0 == null ? 0.016 : (t - t0) / 1000); t0 = t;
      v += ((-rigidez * (x - para) - amortecimento * v) / massa) * dt; x += v * dt;
      if (Math.abs(v) < tol * 10 && Math.abs(x - para) < tol) { aoMudar && aoMudar(para); aoFim && aoFim(); return; }
      aoMudar && aoMudar(x); id = requestAnimationFrame(passo);
    };
    id = requestAnimationFrame(passo);
    return { parar() { cancelAnimationFrame(id); } };
  }

  /* 21 · número que troca de dígito: só os dígitos que mudaram sobem */
  const fmt = v => typeof v === 'number' ? v.toLocaleString('pt-BR', { maximumFractionDigits: 2 }) : String(v);
  function numero(el, valor, { formato = fmt } = {}) {
    const novo = formato(valor), velho = el.dataset.mvNum != null ? el.dataset.mvNum : (el.textContent.trim() || null);
    el.dataset.mvNum = novo; el.classList.add('mv-num');
    const leitor = () => el.append(cria('span', 'mv-sr', esc(novo))); // o leitor de tela lê o número inteiro
    if (velho == null || velho === novo || calmo()) {
      el.innerHTML = [...novo].map(c => `<span class="mv-dig" aria-hidden="true"><span>${esc(c)}</span></span>`).join('');
      return leitor();
    }
    const n = Math.max(novo.length, velho.length), a = velho.padStart(n), b = novo.padStart(n);
    el.textContent = '';
    for (let i = 0; i < n; i++) {
      if (a[i] === ' ' && b[i] === ' ') continue;
      const d = cria('span', 'mv-dig'); d.setAttribute('aria-hidden', 'true');
      if (a[i] === b[i]) d.append(cria('span', '', esc(b[i])));
      else {
        if (a[i] !== ' ') { const s = cria('span', 'mv-sai', esc(a[i])); d.append(s); setTimeout(() => s.remove(), 450); }
        if (b[i] !== ' ') d.append(cria('span', 'mv-entra', esc(b[i])));
      }
      el.append(d);
    }
    leitor();
  }

  /* 1 · entrada em cascata com mola */
  function cascata(el, { seletor = ':scope > *', passo = 50 } = {}) {
    const itens = $$(seletor, el);
    itens.forEach((it, i) => { it.style.setProperty('--mv-i', i); it.style.setProperty('--mv-passo', passo + 'ms'); it.classList.remove('mv-surge'); });
    void el.offsetWidth;
    itens.forEach(it => it.classList.add('mv-surge'));
    return itens;
  }

  /* 12 · avisos empilhados (com ação, como Desfazer) */
  let pilha = null, pilhaAberta = false;
  function arruma() {
    if (!pilha) return;
    const ts = [...pilha.children].filter(t => !t.mvSaindo).reverse();
    let y = 0;
    ts.forEach((t, i) => {
      t.style.zIndex = 100 - i;
      if (pilhaAberta) { t.style.transform = `translateY(${-y}px)`; t.style.opacity = 1; y += t.offsetHeight + 8; }
      else { t.style.transform = `translateY(${-i * 10}px) scale(${1 - i * 0.05})`; t.style.opacity = i > 2 ? 0 : 1; }
      t.style.visibility = !pilhaAberta && i > 2 ? 'hidden' : '';
    });
    pilha.style.height = (pilhaAberta ? Math.max(0, y - 8) : (ts[0] ? ts[0].offsetHeight : 0)) + 'px';
  }
  function aviso(texto, { detalhe, acao, duracao = 4000 } = {}) {
    if (!pilha) {
      pilha = cria('section', 'mv-avisos'); pilha.setAttribute('aria-label', 'Avisos'); doc.body.append(pilha);
      const abre = v => { if (pilhaAberta !== v) { pilhaAberta = v; arruma(); } };
      pilha.addEventListener('mouseenter', () => abre(true));
      pilha.addEventListener('mouseleave', () => abre(false));
      pilha.addEventListener('focusin', () => abre(true));
      pilha.addEventListener('focusout', e => { if (!pilha.contains(e.relatedTarget)) abre(false); });
      pilha.addEventListener('click', e => { if (!e.target.closest('button')) abre(true); }); // toque no celular abre a pilha
      doc.addEventListener('pointerdown', e => { if (pilhaAberta && !pilha.contains(e.target)) abre(false); });
    }
    const t = cria('div', 'mv-aviso'); t.setAttribute('role', 'status');
    t.innerHTML = `<div class="mv-aviso-txt"><b>${esc(texto)}</b>${detalhe ? `<span>${esc(detalhe)}</span>` : ''}</div>`;
    let timer;
    const some = () => {
      if (t.mvSaindo) return; t.mvSaindo = true; clearTimeout(timer); arruma();
      t.style.opacity = 0; t.style.transform += ' translateY(24px)';
      setTimeout(() => { t.remove(); arruma(); }, calmo() ? 0 : 350);
    };
    if (acao) { const b = cria('button', 'mv-aviso-acao', esc(acao.rotulo)); b.type = 'button'; b.onclick = () => { try { acao.fazer && acao.fazer(); } finally { some(); } }; t.append(b); }
    t.style.transform = 'translateY(120%)'; t.style.opacity = 0;
    pilha.append(t); calmo() ? arruma() : quadro(arruma);
    const vence = () => { pilhaAberta ? (timer = setTimeout(vence, 1000)) : some(); }; // não some enquanto a pessoa lê
    if (duracao) timer = setTimeout(vence, duracao);
    return { fechar: some };
  }

  /* 13 · menu suspenso rápido (atalhos 1-9, setas, Enter, Esc) */
  function menu(botao, caixa, { aoEscolher } = {}) {
    caixa.classList.add('mv-menu'); caixa.setAttribute('role', 'menu'); caixa.hidden = true;
    const itens = () => $$('[role=menuitem]:not([disabled])', caixa);
    $$('button, a, [data-item]', caixa).forEach((it, i) => {
      it.setAttribute('role', 'menuitem'); it.tabIndex = -1;
      if (i < 9 && !$('kbd', it)) it.append(cria('kbd', 'mv-kbd', String(i + 1)));
    });
    botao.setAttribute('aria-haspopup', 'menu'); botao.setAttribute('aria-expanded', 'false');
    let aberto = false;
    const poe = () => {
      const r = botao.getBoundingClientRect(), w = caixa.offsetWidth, h = caixa.offsetHeight;
      let x = r.left, y = r.bottom + 6, ox = 'left', oy = 'top';
      if (x + w > innerWidth - 8) { x = Math.max(8, r.right - w); ox = 'right'; }
      if (y + h > innerHeight - 8 && r.top - h - 6 > 8) { y = r.top - h - 6; oy = 'bottom'; }
      Object.assign(caixa.style, { left: x + 'px', top: y + 'px', transformOrigin: oy + ' ' + ox });
    };
    const foca = i => { const l = itens(); if (l.length) l[((i % l.length) + l.length) % l.length].focus(); };
    const fora = e => { if (!caixa.contains(e.target) && !botao.contains(e.target)) fechar(false); };
    const abrir = () => {
      if (aberto) return; aberto = true; caixa.hidden = false; poe();
      botao.setAttribute('aria-expanded', 'true'); calmo() ? caixa.classList.add('on') : quadro(() => aberto && caixa.classList.add('on'));
      foca(0); doc.addEventListener('pointerdown', fora, true);
    };
    const fechar = (volta = true) => {
      if (!aberto) return; aberto = false; caixa.classList.remove('on'); botao.setAttribute('aria-expanded', 'false');
      doc.removeEventListener('pointerdown', fora, true);
      setTimeout(() => { if (!aberto) caixa.hidden = true; }, calmo() ? 0 : 120);
      if (volta) botao.focus();
    };
    const escolhe = it => { const i = itens().indexOf(it); fechar(); aoEscolher && aoEscolher(it, i); };
    botao.addEventListener('click', () => aberto ? fechar() : abrir());
    botao.addEventListener('keydown', e => { if (e.key === 'ArrowDown') { e.preventDefault(); abrir(); } });
    caixa.addEventListener('click', e => { const it = e.target.closest('[role=menuitem]'); if (it) escolhe(it); });
    caixa.addEventListener('keydown', e => {
      const l = itens(), i = l.indexOf(doc.activeElement);
      if (e.key === 'ArrowDown') foca(i + 1); else if (e.key === 'ArrowUp') foca(i - 1);
      else if (e.key === 'Home') foca(0); else if (e.key === 'End') foca(-1);
      else if (e.key === 'Escape') fechar(); else if (e.key === 'Tab') { fechar(false); return; }
      else if (/^[1-9]$/.test(e.key) && l[e.key - 1]) escolhe(l[e.key - 1]);
      else return;
      e.preventDefault();
    });
    return { abrir, fechar };
  }

  /* 14 · cartão que vira tela (e volta) */
  function cartaoTela(cartao, { aoAbrir, aoFechar } = {}) {
    cartao.classList.add('mv-cartao');
    if (!/^(BUTTON|A)$/.test(cartao.tagName) && !cartao.hasAttribute('tabindex')) { cartao.tabIndex = 0; cartao.setAttribute('role', 'button'); }
    cartao.setAttribute('aria-expanded', 'false');
    const det = $('.mv-detalhe', cartao);
    let aberto = false, vaga, raio, estilo, ocupado = false;
    const tecla = e => { if (e.key === 'Escape') fechar(); };
    const abrir = () => {
      if (aberto || ocupado) return; aberto = true;
      const r = cartao.getBoundingClientRect(), cs = getComputedStyle(cartao);
      raio = cs.borderRadius; estilo = cartao.getAttribute('style');
      vaga = cria('div', 'mv-vaga'); vaga.style.cssText = `width:${r.width}px;height:${r.height}px;margin:${cs.margin};flex:none`;
      cartao.after(vaga);
      Object.assign(cartao.style, { position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', margin: 0, zIndex: 70, borderRadius: raio });
      cartao.classList.add('aberto'); cartao.setAttribute('aria-expanded', 'true'); doc.documentElement.style.overflow = 'hidden';
      const mostra = () => { if (det) { det.classList.add('mostra'); if (!det.hasAttribute('tabindex')) det.tabIndex = -1; det.focus({ preventScroll: true }); } aoAbrir && aoAbrir(); };
      void cartao.offsetWidth; cartao.classList.add('mv-anda');
      Object.assign(cartao.style, { left: 0, top: 0, width: '100%', height: '100%', borderRadius: 0 });
      calmo() ? mostra() : setTimeout(() => aberto && mostra(), 350);
      doc.addEventListener('keydown', tecla);
    };
    const fechar = () => {
      if (!aberto) return; aberto = false; ocupado = true; doc.removeEventListener('keydown', tecla);
      det && det.classList.remove('mostra'); cartao.scrollTop = 0;
      const r = vaga.getBoundingClientRect();
      Object.assign(cartao.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', borderRadius: raio });
      const fim = () => {
        cartao.classList.remove('aberto', 'mv-anda'); estilo == null ? cartao.removeAttribute('style') : cartao.setAttribute('style', estilo);
        vaga.remove(); doc.documentElement.style.overflow = ''; cartao.setAttribute('aria-expanded', 'false'); ocupado = false;
        cartao.focus({ preventScroll: true }); aoFechar && aoFechar();
      };
      calmo() ? fim() : setTimeout(fim, 500);
    };
    cartao.addEventListener('click', e => {
      if (e.target.closest('[data-voltar]')) { e.stopPropagation(); fechar(); }
      else if (!aberto) abrir();
    });
    cartao.addEventListener('keydown', e => { if (!aberto && e.target === cartao && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); abrir(); } });
    return { abrir, fechar };
  }

  /* 8 · busca estilo Spotlight: buscar(texto) devolve [{titulo, detalhe}] (ou Promise); abrir(item) */
  function busca({ buscar, abrir: abreItem, atalho = 'k', dica = 'Buscar', max = 8 } = {}) {
    const id = 'mv-busca-' + (++conta);
    const fundo = cria('div', 'mv-busca'); fundo.hidden = true;
    fundo.innerHTML = `<div class="mv-busca-caixa" role="dialog" aria-modal="true" aria-label="${esc(dica)}"><label class="mv-busca-campo vidro"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input type="search" placeholder="${esc(dica)}" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="${id}"></label><div class="mv-busca-res vidro" id="${id}" role="listbox"></div></div>`;
    doc.body.append(fundo);
    const campo = $('input', fundo), res = $('.mv-busca-res', fundo);
    let itens = [], sel = 0, vez = 0, antes = null, t, q = '';
    const pinta = () => {
      res.innerHTML = itens.length
        ? itens.map((it, i) => `<div role="option" id="${id}-${i}" aria-selected="${i === sel}" class="mv-busca-item${i === sel ? ' sel' : ''}"><span>${esc(it.titulo)}</span>${it.detalhe ? `<small>${esc(it.detalhe)}</small>` : ''}</div>`).join('')
        : (q ? `<div class="mv-busca-vazio">Nada com “${esc(q)}”. Tente outra palavra.</div>` : '');
      res.classList.toggle('on', !!q);
      campo.setAttribute('aria-expanded', String(itens.length > 0));
      itens.length ? campo.setAttribute('aria-activedescendant', `${id}-${sel}`) : campo.removeAttribute('aria-activedescendant');
    };
    campo.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        const v = ++vez; q = campo.value.trim();
        let r = [];
        try { r = q ? await buscar(q) : []; } catch (e) { r = []; }
        if (v !== vez) return;
        itens = (r || []).slice(0, max); sel = 0; pinta();
      }, 80);
    });
    const escolhe = i => { const it = itens[i]; if (!it) return; fechar(); abreItem && abreItem(it); };
    campo.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { sel = Math.min(itens.length - 1, sel + 1); pinta(); }
      else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); pinta(); }
      else if (e.key === 'Enter') escolhe(sel);
      else if (e.key === 'Escape') fechar();
      else return;
      e.preventDefault();
    });
    res.addEventListener('click', e => { const o = e.target.closest('[role=option]'); if (o) escolhe([...res.children].indexOf(o)); });
    fundo.addEventListener('pointerdown', e => { if (e.target === fundo) fechar(); });
    function abrir() {
      antes = doc.activeElement; fundo.hidden = false; campo.value = ''; q = ''; itens = []; pinta();
      calmo() ? fundo.classList.add('on') : quadro(() => fundo.classList.add('on'));
      campo.focus();
    }
    function fechar() {
      fundo.classList.remove('on');
      setTimeout(() => { if (!fundo.classList.contains('on')) fundo.hidden = true; }, calmo() ? 0 : 200);
      antes && antes.focus && antes.focus();
    }
    if (atalho) doc.addEventListener('keydown', e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === atalho) { e.preventDefault(); fundo.hidden ? abrir() : fechar(); }
    });
    return { abrir, fechar };
  }

  /* 10 · copiar que vira check (volta em 2 s) */
  function copiar(botao, texto, { tempo = 2000 } = {}) {
    botao.classList.add('mv-copiar');
    if (!$('.mv-ico', botao)) botao.insertAdjacentHTML('afterbegin', '<span class="mv-ico" aria-hidden="true"><svg class="mv-ico-a" viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="8.5" height="8.5" rx="2"/><path d="M2.5 10.5V4A1.5 1.5 0 0 1 4 2.5h6.5"/></svg><svg class="mv-ico-b" viewBox="0 0 16 16"><path d="M3 8.5l3.2 3.2L13 4.5"/></svg></span>');
    const rotulo = botao.getAttribute('aria-label') || (botao.textContent.trim() ? null : 'Copiar');
    if (rotulo) botao.setAttribute('aria-label', rotulo);
    let timer;
    botao.addEventListener('click', async () => {
      const txt = typeof texto === 'function' ? texto() : texto;
      try { await navigator.clipboard.writeText(txt); }
      catch (e) { const a = cria('textarea'); a.value = txt; a.style.cssText = 'position:fixed;opacity:0'; doc.body.append(a); a.select(); try { doc.execCommand('copy'); } catch (_) {} a.remove(); }
      botao.classList.add('ok'); if (rotulo) botao.setAttribute('aria-label', 'Copiado');
      clearTimeout(timer); timer = setTimeout(() => { botao.classList.remove('ok'); if (rotulo) botao.setAttribute('aria-label', rotulo); }, tempo);
    });
  }

  /* 5 · título grande que encolhe acompanhando a rolagem (usa .titulo-g e .nav do apple.css) */
  function tituloGrande({ titulo, nav, rolagem = G, distancia = 40 } = {}) {
    let pend = false;
    const pos = () => rolagem === G ? G.scrollY : rolagem.scrollTop;
    const atualiza = () => {
      pend = false;
      const t = Math.min(1, Math.max(0, pos() / distancia));
      titulo.style.opacity = 1 - t;
      titulo.style.transform = calmo() ? '' : `translateY(${-t * 6}px) scale(${1 - t * 0.04})`;
      titulo.style.transformOrigin = 'left';
      nav.classList.toggle('encolhida', t >= 1);
    };
    rolagem.addEventListener('scroll', () => { if (!pend) { pend = true; requestAnimationFrame(atualiza); } }, { passive: true });
    atualiza();
    return { atualiza };
  }

  /* 6 · bolha da barra de abas que estica enquanto anda */
  function abas(barra, { aoTrocar, ativa = '.on' } = {}) {
    let b = $('.bolha, .mv-bolha', barra);
    if (!b) { b = cria('span', 'mv-bolha'); b.setAttribute('aria-hidden', 'true'); barra.prepend(b); }
    b.classList.add('mv-bolha');
    const bts = () => $$('button, a', barra);
    const poe = (x, anda) => {
      if (!x) return;
      b.style.left = x.offsetLeft + 'px'; b.style.width = x.offsetWidth + 'px';
      if (anda && !calmo()) { b.classList.add('anda'); setTimeout(() => b.classList.remove('anda'), 280); }
    };
    const ir = x => {
      bts().forEach(y => { y.classList.toggle('on', y === x); y === x ? y.setAttribute('aria-current', 'page') : y.removeAttribute('aria-current'); });
      poe(x, true); aoTrocar && aoTrocar(x, bts().indexOf(x));
    };
    barra.addEventListener('click', e => { const x = e.target.closest('button, a'); if (x && barra.contains(x)) ir(x); });
    const inicial = () => { const tr = b.style.transition; b.style.transition = 'none'; poe($(ativa, barra) || bts()[0]); void b.offsetWidth; b.style.transition = tr; };
    inicial(); G.addEventListener('resize', inicial);
    return { ir: i => ir(bts()[i]) };
  }

  /* 7 · fundo que segue o mouse nas abas (e o fio da aba ativa) */
  function abasMouse(barra, { ativa = '.on', aoTrocar } = {}) {
    barra.classList.add('mv-abas-mouse');
    const hv = cria('span', 'mv-hv'), fio = cria('span', 'mv-fio');
    hv.setAttribute('aria-hidden', 'true'); fio.setAttribute('aria-hidden', 'true');
    barra.prepend(hv); barra.append(fio);
    const mede = (el, x) => { el.style.left = x.offsetLeft + 'px'; el.style.width = x.offsetWidth + 'px'; };
    barra.addEventListener('pointerover', e => {
      const x = e.target.closest('button, a'); if (!x || e.pointerType !== 'mouse') return;
      if (!hv.classList.contains('on')) { hv.style.transition = 'none'; mede(hv, x); void hv.offsetWidth; hv.style.transition = ''; }
      else mede(hv, x);
      hv.classList.add('on');
    });
    barra.addEventListener('pointerleave', () => hv.classList.remove('on'));
    barra.addEventListener('click', e => {
      const x = e.target.closest('button, a'); if (!x || !barra.contains(x)) return;
      $$('button, a', barra).forEach(y => y.classList.toggle('on', y === x)); mede(fio, x);
      aoTrocar && aoTrocar(x);
    });
    const marca = () => { const a = $(ativa, barra); if (a) { const tr = fio.style.transition; fio.style.transition = 'none'; mede(fio, a); void fio.offsetWidth; fio.style.transition = tr; } };
    marca(); G.addEventListener('resize', marca);
  }

  /* 9 · slider elástico: passa da ponta, estica; ao soltar, volta com mola */
  function slider(el, { min = 0, max = 100, valor = min, passo = 1, rotulo = 'Valor', formato = String, aoMudar } = {}) {
    el.classList.add('mv-slider'); el.innerHTML = '<i class="mv-slider-cheio"></i>'; el.tabIndex = 0;
    el.setAttribute('role', 'slider'); el.setAttribute('aria-label', rotulo);
    el.setAttribute('aria-valuemin', min); el.setAttribute('aria-valuemax', max);
    const cheio = el.firstChild;
    let v = valor, arrasta = false, volta = null, s = 0;
    const define = (n, avisa = true) => {
      n = Math.min(max, Math.max(min, Math.round((n - min) / passo) * passo + min));
      n = +n.toFixed(6);
      const mudou = n !== v; v = n;
      cheio.style.width = ((v - min) / (max - min)) * 100 + '%';
      el.setAttribute('aria-valuenow', v); el.setAttribute('aria-valuetext', formato(v));
      if (avisa && mudou && aoMudar) aoMudar(v);
    };
    const estica = x => { s = x; el.style.transform = x ? `scale(${1 + x},${1 - x * 0.6})` : ''; };
    const move = e => {
      const r = el.getBoundingClientRect(), p = (e.clientX - r.left) / r.width;
      el.style.transformOrigin = p > 1 ? 'left' : p < 0 ? 'right' : 'center';
      if (!calmo()) estica(Math.min(0.08, (p > 1 ? p - 1 : p < 0 ? -p : 0) * 0.25));
      define(min + Math.min(1, Math.max(0, p)) * (max - min));
    };
    el.addEventListener('pointerdown', e => { arrasta = true; volta && volta.parar(); el.setPointerCapture(e.pointerId); move(e); });
    el.addEventListener('pointermove', e => { if (arrasta) move(e); });
    const solta = () => { if (!arrasta) return; arrasta = false; volta = mola({ de: s, para: 0, rigidez: 320, amortecimento: 12, aoMudar: estica }); };
    el.addEventListener('pointerup', solta); el.addEventListener('pointercancel', solta);
    el.addEventListener('keydown', e => {
      const d = { ArrowRight: passo, ArrowUp: passo, ArrowLeft: -passo, ArrowDown: -passo, PageUp: passo * 10, PageDown: -passo * 10 }[e.key];
      if (d) define(v + d); else if (e.key === 'Home') define(min); else if (e.key === 'End') define(max); else return;
      e.preventDefault();
    });
    v = null; define(valor, false);
    return { get valor() { return v; }, definir: n => define(n, false) };
  }

  /* 11 · Construindo... pronto */
  function construindo(el, { titulo = 'Atualizando', estado = 'Construindo' } = {}) {
    el.classList.add('mv-build');
    el.innerHTML = `<div class="mv-build-topo"><b>${esc(titulo)}</b><span class="mv-estado trabalhando" role="status"><i></i>${esc(estado)}</span></div><div class="mv-log"></div>`;
    el.setAttribute('aria-busy', 'true');
    const est = $('.mv-estado', el), log = $('.mv-log', el);
    const linha = (t, cls = '') => { const d = cria('div', 'mv-log-linha ' + cls, t); log.append(d); log.scrollTop = log.scrollHeight; return d; };
    const fim = (cls, t) => { est.className = 'mv-estado ' + cls; est.innerHTML = '<i></i>' + esc(t); el.removeAttribute('aria-busy'); };
    return {
      linha: t => linha(esc(t)),
      pronto(t = 'Pronto', link) { fim('pronto', t); if (link) linha(`→ <a href="${esc(link.url)}">${esc(link.texto || link.url)}</a>`, 'forte'); },
      erro(t = 'Falhou', detalhe) { fim('falha', t); if (detalhe) linha(esc(detalhe), 'forte'); }
    };
  }

  /* 15 · "Pensando" com brilho e os passos embaixo */
  function pensando(el, { texto = 'Pensando' } = {}) {
    el.innerHTML = `<div class="mv-pensando" role="status">${esc(texto)}</div><div class="mv-passos"></div>`;
    const t = el.firstChild, ps = el.lastChild, ini = Date.now();
    return {
      passo(x) { ps.append(cria('div', 'mv-passo', esc(x))); },
      fim(rotulo) { t.classList.add('fim'); t.textContent = rotulo || `Pensou por ${Math.max(1, Math.round((Date.now() - ini) / 1000))} s`; }
    };
  }

  /* 16 · brilho de borda da IA: SÓ enquanto ela trabalha; chame .parar() no fim */
  function brilhoIA(el) {
    const tela = !el || el === doc.body || el === doc.documentElement;
    const arco = cria('span', 'mv-arco' + (tela ? ' tela' : ''), '<span><i></i></span><i></i>');
    arco.setAttribute('aria-hidden', 'true');
    let solta = () => {};
    if (tela) doc.body.append(arco); else { solta = posiciona(el); el.append(arco); el.setAttribute('aria-busy', 'true'); }
    calmo() ? arco.classList.add('on') : quadro(() => arco.classList.add('on'));
    return {
      parar() {
        arco.classList.remove('on'); if (!tela) el.removeAttribute('aria-busy');
        setTimeout(() => { arco.remove(); solta(); }, calmo() ? 0 : 400);
      }
    };
  }

  /* 17 · fontes da resposta: cartõezinhos em cascata e [1] [2] viram etiquetas na resposta */
  function fontes(el, lista, { resposta, aoAbrir } = {}) {
    el.classList.add('mv-fontes');
    el.innerHTML = lista.map((f, i) => {
      const tag = f.url ? 'a' : 'button', attr = f.url ? `href="${esc(f.url)}" target="_blank" rel="noopener"` : 'type="button"';
      return `<${tag} ${attr} class="mv-fonte" style="--mv-i:${i}" data-n="${i + 1}"><b>${esc(f.titulo)}</b><span><i style="background:${esc(f.cor || 'var(--cinza)')}"></i>${f.dominio ? esc(f.dominio) + ' · ' : ''}${i + 1}</span></${tag}>`;
    }).join('');
    if (aoAbrir) el.addEventListener('click', e => { const c = e.target.closest('.mv-fonte'); if (c && !c.href) aoAbrir(lista[c.dataset.n - 1], c.dataset.n - 1); });
    if (!resposta) return;
    resposta.classList.add('mv-resposta'); resposta.style.setProperty('--mv-atraso', (lista.length * 80 + 150) + 'ms');
    const w = doc.createTreeWalker(resposta, NodeFilter.SHOW_TEXT), nos = [];
    while (w.nextNode()) if (/\[\d+\]/.test(w.currentNode.nodeValue)) nos.push(w.currentNode);
    nos.forEach(no => {
      const frag = doc.createDocumentFragment();
      no.nodeValue.split(/(\[\d+\])/).forEach(p => {
        const m = p.match(/^\[(\d+)\]$/);
        if (m && lista[m[1] - 1]) { const b = cria('button', 'mv-cit', m[1]); b.type = 'button'; b.dataset.n = m[1]; b.setAttribute('aria-label', `Fonte ${m[1]}: ${lista[m[1] - 1].titulo}`); frag.append(b); }
        else if (p) frag.append(p);
      });
      no.replaceWith(frag);
    });
    resposta.addEventListener('click', e => {
      const b = e.target.closest('.mv-cit'); if (!b) return;
      const c = $(`.mv-fonte[data-n="${b.dataset.n}"]`, el); if (!c) return;
      c.scrollIntoView({ block: 'nearest', inline: 'center', behavior: calmo() ? 'auto' : 'smooth' });
      c.classList.add('pisca'); setTimeout(() => c.classList.remove('pisca'), 1200);
    });
  }

  /* 18 · texto que acende palavra por palavra ao rolar */
  function acender(el, { rolagem = G } = {}) {
    if (!el.dataset.mvAceso) {
      el.dataset.mvAceso = '1';
      const w = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT), nos = [];
      while (w.nextNode()) nos.push(w.currentNode);
      nos.forEach(no => {
        const frag = doc.createDocumentFragment();
        no.nodeValue.split(/(\s+)/).forEach(p => { if (!p) return; frag.append(/^\s+$/.test(p) ? p : cria('span', 'mv-palavra', esc(p))); });
        no.replaceWith(frag);
      });
    }
    const ps = $$('.mv-palavra', el);
    if (calmo()) { ps.forEach(p => p.classList.add('on')); return { atualiza() {} }; }
    let pend = false;
    const atualiza = () => {
      pend = false;
      let topo = 0, alt = G.innerHeight, fimRolagem;
      if (rolagem === G) fimRolagem = G.scrollY + alt >= doc.documentElement.scrollHeight - 2;
      else { const c = rolagem.getBoundingClientRect(); topo = c.top; alt = c.height; fimRolagem = rolagem.scrollTop + rolagem.clientHeight >= rolagem.scrollHeight - 2; }
      const r = el.getBoundingClientRect();
      let p = (topo + alt * 0.85 - r.top) / (alt * 0.5 + r.height);
      if (fimRolagem) p = 1;
      p = Math.min(1, Math.max(0, p));
      ps.forEach((s, i) => s.classList.toggle('on', i < p * ps.length));
    };
    const pede = () => { if (!pend) { pend = true; requestAnimationFrame(atualiza); } };
    rolagem.addEventListener('scroll', pede, { passive: true }); G.addEventListener('resize', pede);
    atualiza();
    return { atualiza };
  }

  /* 20 · cartão que inclina seguindo o mouse (um lugar só por app; no toque fica parado) */
  function inclinar(el, { graus = 12 } = {}) {
    if (!(G.matchMedia && G.matchMedia('(hover: hover) and (pointer: fine)').matches)) return;
    posiciona(el); el.classList.add('mv-inclina');
    const luz = cria('span', 'mv-luz'); luz.setAttribute('aria-hidden', 'true'); el.append(luz);
    el.addEventListener('pointermove', e => {
      if (calmo()) return;
      const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      el.classList.add('mexendo');
      el.style.transform = `perspective(800px) rotateY(${(x - 0.5) * graus * 2}deg) rotateX(${(0.5 - y) * graus * 2}deg)`;
      el.style.setProperty('--mv-gx', x * 100 + '%'); el.style.setProperty('--mv-gy', y * 100 + '%');
    });
    el.addEventListener('pointerleave', () => { el.classList.remove('mexendo'); el.style.transform = ''; });
  }

  /* 2 · barras do app Saúde: tocar numa barra mostra o valor dela; tocar de novo volta à média */
  function barras(el, dados, { rotulo = 'Média', detalhe = '', unidade = '', cor, formato = v => v.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) } = {}) {
    const media = dados.reduce((s, d) => s + d.valor, 0) / (dados.length || 1);
    const maior = Math.max(0, ...dados.map(d => d.valor)) || 1;
    el.classList.add('mv-saude'); if (cor) el.style.setProperty('--mv-barra-cor', cor);
    const eixo = dados.some(d => d.curto) ? `<div class="mv-saude-eixo" aria-hidden="true">${dados.map(d => `<span>${esc(d.curto || '')}</span>`).join('')}</div>` : '';
    el.innerHTML = `<div class="mv-saude-rot"></div><div class="mv-saude-val"><span class="mv-saude-num"></span><span class="mv-saude-un">${esc(unidade)}</span></div><div class="mv-saude-det"></div>`
      + `<div class="mv-saude-barras">${dados.map((d, i) => `<button type="button" style="--mv-i:${i}" aria-pressed="false" aria-label="${esc(d.rotulo)}: ${esc(formato(d.valor))} ${esc(unidade)}"><i style="height:${Math.max(0, d.valor) / maior * 100}%"></i></button>`).join('')}</div>${eixo}`;
    const rot = $('.mv-saude-rot', el), num = $('.mv-saude-num', el), det = $('.mv-saude-det', el), bs = $$('.mv-saude-barras button', el);
    let sel = null;
    const mostra = i => {
      sel = i; const d = i == null ? null : dados[i];
      rot.textContent = d ? d.rotulo : rotulo; det.textContent = d ? (d.detalhe || '') : detalhe;
      numero(num, d ? d.valor : media, { formato });
      bs.forEach((b, j) => { b.classList.toggle('apagada', i != null && j !== i); b.setAttribute('aria-pressed', String(j === i)); });
    };
    bs.forEach((b, i) => b.addEventListener('click', () => mostra(sel === i ? null : i)));
    mostra(null);
    return { mostrar: mostra };
  }

  /* 3 · lista com teclado: J/K ou setas andam, Home/End, Enter abre */
  function lista(el, { seletor = '[data-item]', aoAbrir } = {}) {
    const itens = () => $$(seletor, el);
    let k = 0;
    const vai = (n, foco = true) => {
      const l = itens(); if (!l.length) return;
      k = ((n % l.length) + l.length) % l.length;
      l.forEach((x, i) => { x.classList.add('mv-item'); x.classList.toggle('mv-ativo', i === k); x.tabIndex = i === k ? 0 : -1; });
      if (foco) { l[k].focus({ preventScroll: true }); l[k].scrollIntoView({ block: 'nearest' }); }
    };
    el.addEventListener('keydown', e => {
      if (e.target.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Enter' && !e.target.matches(seletor) && e.target.closest('button, a, summary, [role=button]')) return; // o foco está num controle da linha: ele mesmo responde
      const d = { j: 1, J: 1, ArrowDown: 1, k: -1, K: -1, ArrowUp: -1 }[e.key];
      if (d) vai(k + d); else if (e.key === 'Home') vai(0); else if (e.key === 'End') vai(-1);
      else if (e.key === 'Enter' && aoAbrir) aoAbrir(itens()[k], k); else return;
      e.preventDefault();
    });
    el.addEventListener('click', e => { const x = e.target.closest(seletor); if (x && el.contains(x)) vai(itens().indexOf(x), false); });
    vai(0, false);
    return { ir: vai };
  }

  /* 4 · etiqueta de status (cor + ícone + texto; nunca só a cor) */
  const ESTADOS = { ok: 'ok', pago: 'ok', feito: 'ok', feita: 'ok', pronto: 'ok', ativo: 'ok', ativa: 'ok', aprovado: 'ok', pendente: 'pendente', aguardando: 'pendente', pausado: 'pendente', pausada: 'pendente', falha: 'falha', falhou: 'falha', erro: 'falha', atrasada: 'falha', recusado: 'falha', aviso: 'aviso', atencao: 'aviso', info: 'info', novo: 'info', nova: 'info' };
  function etiqueta(estado, texto) {
    const k = String(estado || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    return cria('span', 'mv-etq ' + (ESTADOS[k] || 'neutro'), esc(texto == null ? estado : texto));
  }

  /* 22 · deslizar a linha (toque): puxar além do limite faz a ação; antes disso a linha volta.
     Delegado no contêiner, então vale para linhas redesenhadas depois. Ações por lado: 'direita' = o dedo vai
     para a direita. A ação precisa existir também em botão ou menu (gesto é atalho, nunca o único caminho). */
  function deslizar(el, { seletor = '[data-item]', direita, esquerda, limite = 96 } = {}) {
    let g = null, engole = false;
    const lado = (acao, linha) => { const a = typeof acao === 'function' ? acao(linha) : acao; return a || null; };
    const solta = (volta = true) => {
      if (!g) return; const { linha, fundo, dx, repor, estilo } = g; g = null;
      const limpa = () => { fundo.remove(); linha.classList.remove('mv-puxa'); linha.style.transform = estilo; repor(); };
      if (!volta || !dx) return limpa();
      mola({ de: dx, para: 0, rigidez: 320, amortecimento: 32, aoMudar: x => { linha.style.transform = `translateX(${x}px)`; }, aoFim: limpa });
    };
    el.addEventListener('pointerdown', e => {
      engole = false;
      if (e.pointerType === 'mouse' || g || e.target.closest('input, textarea, select, [contenteditable], [data-sem-deslizar]')) return;
      const linha = e.target.closest(seletor);
      if (!linha || !el.contains(linha) || linha.classList.contains('mv-puxa')) return;
      if (e.clientX < 24) return; // a beirada é do "voltar" do iPhone
      g = { linha, id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, anda: false, passou: false };
    });
    el.addEventListener('pointermove', e => {
      if (!g || e.pointerId !== g.id) return;
      const mx = e.clientX - g.x, my = e.clientY - g.y;
      if (!g.anda) {
        if (Math.abs(my) > 10 && Math.abs(my) >= Math.abs(mx)) { g = null; return; } // é rolagem
        if (Math.abs(mx) < 12) return;
        g.anda = true; g.estilo = g.linha.style.transform; g.dirOk = lado(direita, g.linha); g.esqOk = lado(esquerda, g.linha);
        const pai = g.linha.parentElement; g.repor = posiciona(pai);
        g.fundo = cria('div', 'mv-desliza'); g.fundo.setAttribute('aria-hidden', 'true');
        Object.assign(g.fundo.style, { left: g.linha.offsetLeft + 'px', top: g.linha.offsetTop + 'px', width: g.linha.offsetWidth + 'px', height: g.linha.offsetHeight + 'px' });
        pai.append(g.fundo); g.linha.classList.add('mv-puxa');
        try { g.linha.setPointerCapture(e.pointerId); } catch (_) {}
      }
      const acao = mx > 0 ? g.dirOk : g.esqOk;
      g.dx = acao ? mx : mx * 0.15; g.acao = acao; g.passou = !!acao && Math.abs(mx) >= limite;
      g.linha.style.transform = `translateX(${g.dx}px)`;
      g.fundo.className = 'mv-desliza ' + (mx > 0 ? 'dir' : 'esq') + (g.passou ? ' passou' : '');
      g.fundo.style.setProperty('--mv-c', (acao && acao.cor) || 'var(--preench)');
      const t = acao ? acao.rotulo : ''; if (g.fundo.textContent !== t) g.fundo.textContent = t;
    });
    el.addEventListener('pointerup', e => {
      if (!g || e.pointerId !== g.id) return;
      if (!g.anda) { g = null; return; }
      engole = true; setTimeout(() => { engole = false; }, 400);
      const { linha, acao, passou } = g; solta(!passou);
      if (passou) acao.fazer(linha);
    });
    el.addEventListener('pointercancel', e => { if (g && e.pointerId === g.id) g.anda ? solta() : (g = null); });
    el.addEventListener('click', e => { if (engole) { engole = false; e.preventDefault(); e.stopPropagation(); } }, true); // o fim do arrasto não abre a linha
    el.classList.add('mv-deslizavel');
  }

  /* 23 · menu de contexto: segurar (toque), botão direito ou Shift+F10 (teclado).
     itens(linha) devolve [{ rotulo, fazer, perigo, desligado }]; vazio = deixa o menu do navegador.
     Com o menu aberto, tocar ou clicar fora só fecha: não aciona nem põe foco no que está embaixo. Soltar o dedo
     que abriu o menu também não (sem isso, o toque vira clique na linha e tira o foco do menu). */
  let ctxAberto = null, soFecha = false, engole = false;
  const foraDoCtx = e => !!ctxAberto && !ctxAberto.contains(e.target);
  doc.addEventListener('pointerdown', e => { engole = false; soFecha = e.button === 0 && foraDoCtx(e); }, true);
  doc.addEventListener('mousedown', e => { if (soFecha) e.preventDefault(); }, true);
  doc.addEventListener('touchend', e => { if (e.cancelable && (soFecha || foraDoCtx(e))) { soFecha = false; e.preventDefault(); } }, { capture: true, passive: false });
  doc.addEventListener('click', e => { if (soFecha && e.detail) { soFecha = false; e.preventDefault(); e.stopPropagation(); } }, true);
  function menuContexto(el, { seletor = '[data-item]', itens, segurar = 450 } = {}) {
    let caixa = null, volta = null, timer = null, toque = null;
    const fechar = (foco = true) => {
      if (!caixa) return; const c = caixa; caixa = null; if (ctxAberto === c) ctxAberto = null; c.classList.remove('on');
      doc.removeEventListener('pointerdown', fora, true); doc.removeEventListener('keydown', esc_, true); G.removeEventListener('scroll', some, true); G.removeEventListener('resize', some);
      $$('.mv-ctx-alvo').forEach(x => x.classList.remove('mv-ctx-alvo'));
      setTimeout(() => c.remove(), calmo() ? 0 : 120);
      if (foco && volta && volta.isConnected) volta.focus({ preventScroll: true });
    };
    const some = () => fechar(false);
    const fora = e => { if (caixa && !caixa.contains(e.target)) fechar(false); };
    const esc_ = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fechar(); } }; // fecha mesmo se o foco saiu do menu
    const abrir = (linha, x, y) => {
      const lista = (itens(linha) || []).filter(Boolean); if (!lista.length) return false;
      fechar(false); volta = doc.activeElement; linha.classList.add('mv-ctx-alvo');
      const c = caixa = ctxAberto = cria('div', 'mv-menu mv-ctx'); c.setAttribute('role', 'menu');
      lista.forEach(it => {
        const b = cria('button', it.perigo ? 'perigo' : '', esc(it.rotulo)); b.type = 'button'; b.tabIndex = -1; b.disabled = !!it.desligado;
        b.setAttribute('role', 'menuitem'); b.addEventListener('click', () => { fechar(); it.fazer(linha); }); c.append(b);
      });
      doc.body.append(c);
      const w = c.offsetWidth, h = c.offsetHeight, px = Math.max(8, Math.min(x, innerWidth - w - 8)), py = y + h > innerHeight - 8 ? Math.max(8, y - h) : y;
      Object.assign(c.style, { left: px + 'px', top: py + 'px', transformOrigin: (py < y ? 'bottom' : 'top') + ' left' });
      calmo() ? c.classList.add('on') : quadro(() => c.classList.add('on'));
      const bs = $$('button:not(:disabled)', c); if (bs[0]) bs[0].focus({ preventScroll: true });
      c.addEventListener('keydown', e => {
        const i = bs.indexOf(doc.activeElement), n = bs.length;
        if (e.key === 'ArrowDown') bs[(i + 1) % n].focus(); else if (e.key === 'ArrowUp') bs[(i - 1 + n) % n].focus();
        else if (e.key === 'Tab') fechar(); else return;
        e.preventDefault(); e.stopPropagation();
      });
      c.addEventListener('contextmenu', e => e.preventDefault());
      doc.addEventListener('pointerdown', fora, true); doc.addEventListener('keydown', esc_, true); G.addEventListener('scroll', some, true); G.addEventListener('resize', some);
      return true;
    };
    const alvo = e => { if (e.target.closest('input, textarea, select, [contenteditable]')) return null; const l = e.target.closest(seletor); return l && el.contains(l) ? l : null; };
    const larga = () => { clearTimeout(timer); timer = null; toque = null; };
    el.addEventListener('contextmenu', e => {
      const l = alvo(e); if (!l) return;
      if (caixa) { e.preventDefault(); return; } // o Android dispara este evento também ao segurar
      if (String(G.getSelection && G.getSelection()) && e.pointerType === 'mouse') return; // texto selecionado: menu do navegador
      let { clientX: x, clientY: y } = e; if (!x && !y) { const r = l.getBoundingClientRect(); x = r.left + 16; y = r.top + r.height / 2; }
      if (abrir(l, x, y)) { e.preventDefault(); clearTimeout(timer); }
    });
    el.addEventListener('keydown', e => { // o Chrome do Mac não avisa "contextmenu" com Shift+F10
      const l = (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && alvo(e); if (!l) return;
      const r = l.getBoundingClientRect(); if (abrir(l, r.left + 16, r.top + Math.min(r.height / 2, 28))) e.preventDefault();
    });
    el.addEventListener('pointerdown', e => {
      larga(); if (e.pointerType === 'mouse') return;
      const l = alvo(e); if (!l) return; toque = { x: e.clientX, y: e.clientY };
      timer = setTimeout(() => { if (toque && !l.classList.contains('mv-puxa') && abrir(l, toque.x, toque.y)) engole = true; larga(); }, segurar);
    });
    el.addEventListener('pointermove', e => { if (toque && Math.hypot(e.clientX - toque.x, e.clientY - toque.y) > 10) larga(); });
    ['pointerup', 'pointercancel'].forEach(t => el.addEventListener(t, () => { larga(); if (engole) setTimeout(() => { engole = false; }, 400); }));
    el.addEventListener('click', e => { if (engole) { engole = false; e.preventDefault(); e.stopPropagation(); } }, true); // soltar o dedo não abre a linha
    el.classList.add('mv-segura');
    return { abrir, fechar };
  }

  /* 24 · menu lateral que espia: com o menu recolhido, passar o mouse na borda esquerda abre o menu por cima da
     tela; tirar o mouse fecha. recolhido() diz a escolha guardada da pessoa; preso() segura o menu aberto (ex.: um
     menu de clique dele). O app chama atualiza() sempre que a escolha muda ou a tela é refeita. */
  function espiar(app, lateral, { classe = 'recolhido', recolhido, preso = () => false } = {}) {
    let aberto = false, t = 0;
    const borda = cria('div', 'mv-borda'); borda.setAttribute('aria-hidden', 'true'); doc.body.append(borda);
    const pinta = () => { const r = !!recolhido(); if (!r) aberto = false; app.classList.toggle(classe, r && !aberto); app.classList.toggle('mv-espia', r && aberto); borda.hidden = !r; };
    const fecha = () => { clearTimeout(t); t = setTimeout(() => { if (preso() || ctxAberto || lateral.matches(':hover') || borda.matches(':hover')) return fecha(); aberto = false; pinta(); }, 300); };
    borda.addEventListener('mouseenter', () => { clearTimeout(t); t = setTimeout(() => { if (recolhido() && !app.hidden) { aberto = true; pinta(); fecha(); } }, 90); });
    borda.addEventListener('mouseleave', () => { if (!aberto) clearTimeout(t); });
    pinta();
    return { atualiza: () => { clearTimeout(t); pinta(); if (aberto) fecha(); } };
  }

  /* 25 · janela única: no lugar do confirm(), do alert() e do prompt() do navegador. Devolve uma Promise:
     false se cancelar (ou Esc); true se confirmar; com `valor`, o texto digitado (pode ser vazio).
     O que apaga começa com o foco no Cancelar, para o Enter não apagar por engano. cancelar: null = só avisa. */
  function janela({ titulo, texto, ok = 'OK', cancelar = 'Cancelar', perigo = false, valor, rotulo, maximo = 120 } = {}) {
    return new Promise(resolve => {
      const id = 'mv-jan-' + (++conta), d = cria('dialog', 'mv-janela'), pede = valor != null;
      d.setAttribute('role', pede ? 'dialog' : 'alertdialog'); d.setAttribute('aria-labelledby', id); if (texto) d.setAttribute('aria-describedby', id + 't');
      d.innerHTML = `<div class="mv-jan-tx"><h2 id="${id}">${esc(titulo)}</h2>${texto ? `<p id="${id}t">${esc(texto)}</p>` : ''}</div>${pede ? `<input type="text" maxlength="${+maximo}" value="${esc(valor)}" aria-label="${esc(rotulo || titulo)}">` : ''}<div class="mv-jan-bts${String(ok).length + String(cancelar || '').length > 24 ? ' pilha' : ''}">${cancelar == null ? '' : `<button type="button" class="nao">${esc(cancelar)}</button>`}<button type="button" class="sim${perigo ? ' perigo' : ''}">${esc(ok)}</button></div>`;
      const inp = $('input', d), sim = $('.sim', d), nao = $('.nao', d);
      let r = false;
      const aceita = () => { r = pede ? inp.value.trim() : true; d.close(); };
      sim.onclick = aceita; if (nao) nao.onclick = () => d.close();
      if (inp) inp.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); aceita(); } };
      // as teclas da janela não chegam aos atalhos do app; clicar nela também não fecha o que está embaixo
      ['keydown', 'pointerdown', 'mousedown', 'click'].forEach(t => d.addEventListener(t, e => e.stopPropagation()));
      d.addEventListener('close', () => { d.remove(); resolve(r); });
      doc.body.append(d); d.showModal();
      if (inp) { inp.focus(); inp.select(); } else (perigo && nao ? nao : sim).focus();
    });
  }

  G.Mov = { calmo, mola, numero, cascata, aviso, menu, cartaoTela, busca, copiar, tituloGrande, abas, abasMouse, slider, construindo, pensando, brilhoIA, fontes, acender, inclinar, barras, lista, etiqueta, deslizar, menuContexto, espiar, janela };
})(window);
// KIT PRONTO
