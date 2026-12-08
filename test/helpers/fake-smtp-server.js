'use strict';

const net = require('node:net');

// A scripted SMTP server for tests. It never touches a real mail server: it
// listens on 127.0.0.1, records every command, and replies according to the
// options passed by each test.
function createFakeServer(options = {}) {
  const {
    greeting = '220 fake ESMTP ready\r\n',
    ehlo = ['250-fake greets you', '250 SIZE 1024'],
    helo = '250 fake\r\n',
    rcpt = '250 2.1.5 OK\r\n',
    dataReply = '250 2.0.0 Message accepted\r\n',
    starttlsReply = '454 4.7.0 TLS not available\r\n',
    starttlsExtra = '',
    authFailure = false,
    authFailureReply = '535 5.7.8 Authentication credentials invalid\r\n',
    silent = false,
  } = options;

  const commands = [];
  const messages = [];
  const sockets = new Set();

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));

    if (silent) {
      return;
    }

    socket.setEncoding('utf8');
    socket.write(greeting);

    let buffer = '';
    let inData = false;
    let dataLines = [];
    let authStage = null;

    socket.on('data', (chunk) => {
      buffer += chunk;

      for (;;) {
        const newline = buffer.indexOf('\r\n');
        if (newline === -1) {
          break;
        }

        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 2);

        if (inData) {
          if (line === '.') {
            inData = false;
            messages.push(`${dataLines.join('\r\n')}\r\n`);
            dataLines = [];
            socket.write(dataReply);
          } else {
            dataLines.push(line);
          }
          continue;
        }

        commands.push(line);
        const upper = line.toUpperCase();

        if (authStage === 'username') {
          authStage = 'password';
          socket.write('334 UGFzc3dvcmQ6\r\n');
          continue;
        }

        if (authStage === 'password') {
          authStage = null;
          socket.write(authFailure
            ? authFailureReply
            : '235 2.7.0 Authentication successful\r\n');
          continue;
        }

        if (upper.startsWith('EHLO ')) {
          socket.write(`${ehlo.join('\r\n')}\r\n`);
        } else if (upper.startsWith('HELO ')) {
          socket.write(helo);
        } else if (upper === 'STARTTLS') {
          socket.write(`${starttlsReply}${starttlsExtra}`);
        } else if (upper.startsWith('AUTH PLAIN')) {
          socket.write(authFailure
            ? authFailureReply
            : '235 2.7.0 Authentication successful\r\n');
        } else if (upper === 'AUTH LOGIN') {
          authStage = 'username';
          socket.write('334 VXNlcm5hbWU6\r\n');
        } else if (upper.startsWith('MAIL FROM:')) {
          socket.write('250 2.1.0 Sender OK\r\n');
        } else if (upper.startsWith('RCPT TO:')) {
          socket.write(rcpt);
        } else if (upper === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper === 'RSET') {
          socket.write('250 2.0.0 Reset OK\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        } else {
          socket.write('500 5.5.2 Command not recognized\r\n');
        }
      }
    });
  });

  return {
    server,
    commands,
    messages,
    listen(host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, host, () => {
          server.removeListener('error', reject);
          resolve(server.address().port);
        });
      });
    },
    async close() {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { createFakeServer };
