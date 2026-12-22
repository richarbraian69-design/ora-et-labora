/* Ora et Labora · service worker SÓ dos avisos (Web Push).
   De propósito não há 'fetch' nem cache: a página vem sempre do servidor e nunca fica presa numa versão antiga. */
self.addEventListener('install', function(){ self.skipWaiting(); });
self.addEventListener('activate', function(e){ e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function(e){
  var m = {}; try { m = e.data ? e.data.json() : {}; } catch(err) {}
  var fazer = [self.registration.showNotification(m.titulo || 'Ora et Labora', {
    body: m.corpo || '', tag: m.marca || 'ora', renotify: true, icon: '/icones/icone-192.png?v=2', data: { missao: m.missao || '', tipo: m.tipo || '' }
  })];
  if (typeof m.selo==='number' && self.navigator.setAppBadge) fazer.push((m.selo ? self.navigator.setAppBadge(m.selo) : self.navigator.clearAppBadge()).catch(function(){}));
  e.waitUntil(Promise.all(fazer));
});

/* tocar no aviso: usa a janela que já está aberta; sem nenhuma, abre o app direto na missão */
self.addEventListener('notificationclick', function(e){
  e.notification.close();
  var d = e.notification.data || {}; if (d.tipo==='teste') d = { missao: '', tipo: 'teste' };
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(js){
    var j = js.filter(function(c){ return c.focused; })[0] || js.filter(function(c){ return c.visibilityState==='visible'; })[0] || js[0];
    if (j){ j.postMessage({ ora: 'aviso', missao: d.missao, tipo: d.tipo }); return j.focus().catch(function(){}); }
    return self.clients.openWindow(d.tipo==='teste' ? '/' : '/?aviso=' + encodeURIComponent(d.missao || 'lista'));
  }));
});
