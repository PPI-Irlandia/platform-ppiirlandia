#!/usr/bin/env node
// A fake Brevo SMTP relay for the tests: plain SMTP (no TLS) on a test host,
// AUTH PLAIN and LOGIN with made-up credentials, and every message kept in
// memory. No packages: Node's own net and http.
//
//   node fake-smtp.mjs                 SMTP on 2525, HTTP on 8025
//   env FAKE_SMTP_PORT, FAKE_HTTP_PORT, FAKE_SMTP_USER, FAKE_SMTP_PASS
//
// HTTP (for tests/e2e/test_blast.py):
//   GET    /messages   [{ from, to: [...], data }]  every accepted message
//   DELETE /messages   forgets them
//
// What a made-up recipient makes the server do (the local part's start):
//   refuse550…   RCPT TO answered 550 (failed, may be tried again)
//   refuse421…   RCPT TO answered 421, then the connection closes
//   silent…      no answer after the message (uncertain)
// Every other recipient is accepted. Unit tests also call startFakeSmtp().

import http from 'node:http';
import net from 'node:net';

const decode = (b64) => Buffer.from(b64, 'base64').toString('utf8');

/**
 * @param {{ user?: string, pass?: string, port?: number, host?: string, greeting?: boolean }} [options]
 *   greeting false: never answers (a server that hangs)
 * @returns {Promise<{ port: number, messages: object[], connections: () => number, close: () => Promise<void> }>}
 */
export function startFakeSmtp({ user = 'fake-login@example.test', pass = 'fake-smtp-key', port = 0, host = '127.0.0.1', greeting = true } = {}) {
  const messages = [];
  const sockets = new Set();
  let opened = 0;

  const server = net.createServer((socket) => {
    opened += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    if (!greeting) return;
    const reply = (line) => { if (!socket.destroyed) socket.write(`${line}\r\n`); };
    let buffer = '';
    let state = 'command';
    let authed = false;
    let mail = null;
    let data = [];
    let loginUser = null;

    const checkLogin = (u, p) => {
      authed = u === user && p === pass;
      reply(authed ? '235 2.7.0 Authentication successful' : '535 5.7.8 Authentication failed');
    };

    function command(line) {
      if (state === 'data') {
        if (line === '.') {
          state = 'command';
          const message = { from: mail.from, to: mail.to, data: data.join('\r\n') };
          const silent = mail.to.some((to) => to.startsWith('silent'));
          mail = null;
          data = [];
          if (silent) return;
          messages.push(message);
          reply('250 2.0.0 OK: queued');
          return;
        }
        data.push(line.startsWith('..') ? line.slice(1) : line);
        return;
      }
      if (state === 'login-user') {
        loginUser = decode(line);
        state = 'login-pass';
        reply(`334 ${Buffer.from('Password:').toString('base64')}`);
        return;
      }
      if (state === 'login-pass') {
        state = 'command';
        checkLogin(loginUser, decode(line));
        return;
      }
      const [verb, ...rest] = line.split(' ');
      const arg = rest.join(' ');
      switch (verb.toUpperCase()) {
        case 'EHLO':
        case 'HELO':
          reply('250-fake-smtp.test');
          reply('250 AUTH PLAIN LOGIN');
          return;
        case 'AUTH': {
          const [method, initial] = arg.split(' ');
          if (method.toUpperCase() === 'PLAIN') {
            const [, u, p] = decode(initial ?? '').split('\0');
            checkLogin(u, p);
          } else if (method.toUpperCase() === 'LOGIN') {
            state = 'login-user';
            reply(`334 ${Buffer.from('Username:').toString('base64')}`);
          } else {
            reply('504 5.5.4 Unrecognized authentication type');
          }
          return;
        }
        case 'MAIL':
          if (!authed) {
            reply('530 5.7.0 Authentication required');
            return;
          }
          mail = { from: /<([^>]*)>/.exec(arg)?.[1] ?? '', to: [] };
          reply('250 2.1.0 OK');
          return;
        case 'RCPT': {
          if (!mail) {
            reply('503 5.5.1 MAIL first');
            return;
          }
          const to = /<([^>]*)>/.exec(arg)?.[1] ?? '';
          if (to.startsWith('refuse550')) {
            reply('550 5.1.1 Recipient refused');
            return;
          }
          if (to.startsWith('refuse421')) {
            reply('421 4.7.0 Try again later');
            socket.end();
            return;
          }
          mail.to.push(to);
          reply('250 2.1.5 OK');
          return;
        }
        case 'DATA':
          if (!mail || mail.to.length === 0) {
            reply('503 5.5.1 RCPT first');
            return;
          }
          state = 'data';
          reply('354 End data with <CR><LF>.<CR><LF>');
          return;
        case 'RSET':
          mail = null;
          data = [];
          reply('250 2.0.0 OK');
          return;
        case 'NOOP':
          reply('250 2.0.0 OK');
          return;
        case 'QUIT':
          reply('221 2.0.0 Bye');
          socket.end();
          return;
        default:
          reply('502 5.5.2 Command not recognized');
      }
    }

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let at;
      while ((at = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        command(line);
      }
    });
    reply('220 fake-smtp.test ESMTP');
  });

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      resolve({
        port: server.address().port,
        messages,
        connections: () => opened,
        close: () => new Promise((done) => {
          for (const socket of sockets) socket.destroy();
          server.close(() => done());
        }),
      });
    });
  });
}

// Run as a program (the e2e container): SMTP plus the HTTP view.
if (import.meta.url === `file://${process.argv[1]}`) {
  const smtp = await startFakeSmtp({
    user: process.env.FAKE_SMTP_USER ?? 'fake-login@example.test',
    pass: process.env.FAKE_SMTP_PASS ?? 'fake-smtp-key',
    port: Number(process.env.FAKE_SMTP_PORT ?? 2525),
    host: '0.0.0.0',
  });
  const view = http.createServer((req, res) => {
    if (req.url !== '/messages') {
      res.writeHead(404).end();
      return;
    }
    if (req.method === 'DELETE') smtp.messages.length = 0;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(smtp.messages));
  });
  view.listen(Number(process.env.FAKE_HTTP_PORT ?? 8025), '0.0.0.0', () => {
    process.stdout.write(`fake smtp on ${smtp.port}\n`);
  });
}
