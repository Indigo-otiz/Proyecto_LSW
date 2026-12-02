// Guard de red SOLO para la demostración local (scripts/demo-integral-local.sh): se carga con NODE_OPTIONS=--require en la API.
// No modifica producción: es un preload del proceso de la demo. DEMO_ALLOW_EXTERNAL=1 (valor exacto) lo desactiva.
//
// POLÍTICA (exacta): solo se permiten destinos loopback: «localhost», una IPv4 literal 127.a.b.c completa, ::1 y ::ffff:127.a.b.c.
// Cualquier otro nombre (p. ej. 127.evil.example) o IP se rechaza con código EDEMOGUARD y se registra una línea JSON
// {"demoGuard":"BLOCKED_EXTERNAL_HOST", via, host} en stderr ANTES de resolver DNS o abrir el socket.
//
// CUBRE (APIs interceptadas): fetch, dns.lookup, dns.promises.lookup, dns.resolve*/reverse (y dns.promises.*), dns.Resolver
// (y dns.promises.Resolver) y net.Socket.prototype.connect (por tanto net.connect, http, https, tls y los controladores pg/mongodb
// de este proceso). Los sockets UNIX (path) se permiten.
// NO CUBRE: UDP (dgram), procesos hijo, addons nativos ni código que use ya referencias capturadas antes de cargar el guard.
// No es una garantía de «ningún tráfico externo»: es una barrera para los caminos listados.
'use strict';
if (process.env.DEMO_ALLOW_EXTERNAL !== '1') {
  const dns = require('node:dns');
  const net = require('node:net');
  const IPV4_LOOPBACK = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  const isLoopback = (host) => {
    if (typeof host !== 'string') return false;
    const h = host.replace(/^\[|\]$/g, '').toLowerCase();
    if (h === 'localhost' || h === '::1') return true;
    if (h.startsWith('::ffff:')) return IPV4_LOOPBACK.test(h.slice(7));
    return IPV4_LOOPBACK.test(h);
  };
  const report = (via, host) => process.stderr.write(JSON.stringify({ demoGuard: 'BLOCKED_EXTERNAL_HOST', via, host: String(host) }) + '\n');
  const blocked = (host) => Object.assign(new Error(`demo guard: host no loopback bloqueado (${host})`), { code: 'EDEMOGUARD' });

  // fetch
  const realFetch = globalThis.fetch;
  globalThis.fetch = function guardedFetch(input, init) {
    let host = '';
    try { host = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).hostname; } catch { /* fetch fallará solo */ }
    if (host && !isLoopback(host)) { report('fetch', host); return Promise.reject(new TypeError('fetch failed', { cause: blocked(host) })); }
    return realFetch.call(this, input, init);
  };

  // dns.lookup (callback) y promises.lookup
  const realLookup = dns.lookup;
  dns.lookup = function guardedLookup(hostname, ...rest) {
    if (!isLoopback(hostname)) {
      report('dns.lookup', hostname);
      const cb = rest.find((a) => typeof a === 'function');
      if (cb) return process.nextTick(cb, blocked(hostname));
      throw blocked(hostname);
    }
    return realLookup.call(this, hostname, ...rest);
  };
  const realPLookup = dns.promises.lookup;
  dns.promises.lookup = function guardedPLookup(hostname, ...rest) {
    if (!isLoopback(hostname)) { report('dns.promises.lookup', hostname); return Promise.reject(blocked(hostname)); }
    return realPLookup.call(this, hostname, ...rest);
  };

  // dns.resolve*/reverse y Resolver (callback y promises): siempre consultan servidores DNS: se bloquean salvo destino loopback
  const RESOLVERS = ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt', 'reverse'];
  const wrapCb = (obj, name, via) => {
    const real = obj[name];
    if (typeof real !== 'function') return;
    obj[name] = function guardedResolve(name0, ...rest) {
      if (!isLoopback(name0)) {
        report(via + '.' + name, name0);
        const cb = rest.find((a) => typeof a === 'function');
        if (cb) return process.nextTick(cb, blocked(name0));
        throw blocked(name0);
      }
      return real.call(this, name0, ...rest);
    };
  };
  const wrapPromise = (obj, name, via) => {
    const real = obj[name];
    if (typeof real !== 'function') return;
    obj[name] = function guardedPResolve(name0, ...rest) {
      if (!isLoopback(name0)) { report(via + '.' + name, name0); return Promise.reject(blocked(name0)); }
      return real.call(this, name0, ...rest);
    };
  };
  for (const n of RESOLVERS) {
    wrapCb(dns, n, 'dns');
    wrapPromise(dns.promises, n, 'dns.promises');
    wrapCb(dns.Resolver.prototype, n, 'dns.Resolver');
    wrapPromise(dns.promises.Resolver.prototype, n, 'dns.promises.Resolver');
  }

  // net.Socket.prototype.connect: cubre net.connect, http(s), tls, pg y mongodb
  const realConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(...args) {
    // net.connect() llama a socket.connect([options, cb]) con UN arreglo normalizado: se desempaqueta.
    const a0 = Array.isArray(args[0]) ? args[0][0] : args[0];
    let host;
    if (a0 && typeof a0 === 'object' && !Array.isArray(a0)) {
      if (a0.path) return realConnect.apply(this, args); // socket UNIX
      host = a0.host || 'localhost';
    } else if (typeof a0 === 'number' || (typeof a0 === 'string' && /^\d+$/.test(a0))) {
      host = typeof args[1] === 'string' ? args[1] : 'localhost';
    } else {
      return realConnect.apply(this, args); // ruta de socket UNIX / pipe
    }
    if (!isLoopback(host)) {
      report('net.connect', host);
      const err = blocked(host);
      process.nextTick(() => this.destroy(err));
      return this;
    }
    return realConnect.apply(this, args);
  };
}
