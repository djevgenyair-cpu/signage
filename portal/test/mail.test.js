import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createMailer } from '../src/mail.js';

const quiet = { warn() {}, error() {} };

/** Почтовый сервер на один тест: ответы на команды задаёт answers. */
async function smtp(t, answers = {}) {
  const got = { data: '' };
  const server = net.createServer((s) => {
    let inData = false;
    s.on('error', () => {});
    s.write('220 test ESMTP\r\n');
    s.on('data', (chunk) => {
      if (inData) {
        got.data += chunk;
        if (!got.data.endsWith('\r\n.\r\n')) return;
        inData = false;
        return s.write('250 OK\r\n');
      }
      for (const line of String(chunk).split('\r\n').filter(Boolean)) {
        const cmd = line.split(/[ :]/)[0].toUpperCase();
        if (answers[cmd]) s.write(`${answers[cmd]}\r\n`);
        else if (cmd === 'EHLO') s.write('250-test\r\n250 AUTH PLAIN\r\n');
        else if (cmd === 'AUTH') {
          got.auth = Buffer.from(line.split(' ')[2], 'base64').toString();
          s.write('235 OK\r\n');
        } else if (cmd === 'DATA') {
          inData = true;
          s.write('354 go\r\n');
        } else s.write('250 OK\r\n');
      }
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  return { got, port: server.address().port };
}
const mailer = (port, pass = 'p_a*s=s') => createMailer({ smtpUrl: `smtp://info%40example.ru:${pass}@127.0.0.1:${port}`, from: 'TVEasy <info@example.ru>', log: quiet });

test('письмо уходит, логин с %40 и знаки _ * = в пароле доходят как есть', async (t) => {
  const { got, port } = await smtp(t);
  const m = mailer(port);
  assert.equal(await m.send('r@example.ru', 'Тема', 'Текст'), true);
  assert.equal(got.auth, '\0info@example.ru\0p_a*s=s');
  assert.ok(m.status().okAt);
  assert.equal(m.status().server, `127.0.0.1:${port}`);
});

test('ответ почтового сервера виден, пароль — нет', async (t) => {
  const { port } = await smtp(t, { AUTH: '535 5.7.8 bad password se/cret for info' });
  const m = mailer(port, 'se%2Fcret');
  await assert.rejects(m.send('r@example.ru', 'Тема', 'Текст'), /логин или пароль.*535 5\.7\.8 bad password \*\*\* for info/);
  assert.ok(!JSON.stringify(m.status()).match(/se\/cret|se%2Fcret/));
});

test('отказ по отправителю и по получателю различаются', async (t) => {
  const a = await smtp(t, { MAIL: '550 sender rejected' });
  await assert.rejects(mailer(a.port).send('r@example.ru', 'Т', 'Т'), /MAIL_FROM.*550 sender rejected/);
  const b = await smtp(t, { RCPT: '550 no such user' });
  await assert.rejects(mailer(b.port).send('r@example.ru', 'Т', 'Т'), /адрес получателя.*550 no such user/);
});

test('сервер недоступен', async () => {
  await assert.rejects(mailer(1).send('r@example.ru', 'Т', 'Т'), /Не удалось соединиться/);
});

test('без SMTP_URL почта выключена, неверный SMTP_URL не показывает пароль', async () => {
  const off = createMailer({ smtpUrl: '', log: quiet });
  assert.equal(off.enabled, false);
  assert.equal(await off.send('r@example.ru', 'Т', 'Т'), false);
  for (const url of ['smtps://info%40example.ru:sec/ret@smtp.example.ru:465', 'smtps://info:12/ret@smtp.example.ru:465', 'smtps://info%40example.ru:12?ret@smtp.example.ru', 'smtps://info:12#ret@smtp.example.ru', 'smtp.example.ru', 'https://smtp.example.ru']) {
    const m = createMailer({ smtpUrl: url, log: quiet });
    assert.equal(m.enabled, false, url);
    assert.match(m.status().problem, /записан неверно/);
    assert.ok(!JSON.stringify(m.status()).includes('ret'), url);
    assert.equal(m.status().server, null);
    await assert.rejects(m.send('r@example.ru', 'Т', 'Т'), /записан неверно/);
  }
});

test('на адреса из примеров письма не уходят, и сбоем почты это не считается', async () => {
  const sent = [];
  const m = createMailer({ log: quiet, deliver: async (to) => sent.push(to) });
  for (const to of ['client@example.com', 'A@Mail.Example.ORG', 'a@example.net', 'a@shop.example', 'a@my.test', 'a@x.invalid', 'a@x.localhost']) {
    await assert.rejects(m.send(to, 'Т', 'Т'), /адрес из примера/, to);
  }
  await assert.rejects(m.sendCode('client@example.com', '123456'), /адрес из примера/);
  assert.deepEqual([sent, m.status().error], [[], null]);
  for (const to of ['r@example.ru', 'a@myexample.com', 'a@test.ru', 'example.com@mail.ru', 'a@example.com.ru']) assert.equal(await m.send(to, 'Т', 'Т'), true, to);
});
