// A guided tour of what this API guarantees: `pnpm demo` (needs Docker).
// Uses its own database (bnpl_demo), recreated on every run.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = 'http://127.0.0.1:3100';
const LOG = join(tmpdir(), 'bnpl-demo.log');
const env = {
  ...process.env,
  NODE_ENV: 'test',
  PORT: '3100',
  LOG_LEVEL: 'warn',
  DATABASE_URL: 'postgres://bnpl:bnpl@localhost:5433/bnpl_demo',
  JWT_ACCESS_SECRET: randomBytes(32).toString('base64'),
  KAFKA_BROKERS: '',
  THROTTLE_LIMIT: '10000',
  THROTTLE_AUTH_LIMIT: '1000',
  // The processor often charges and then loses the response. It never declines.
  PROCESSOR_DECLINE_RATE: '0',
  PROCESSOR_FAILURE_RATE: '0',
  PROCESSOR_AMBIGUOUS_TIMEOUT_RATE: '0.35',
};

const paint = (code) => (text) => `\x1b[${code}m${text}\x1b[0m`;
const bold = paint(1);
const dim = paint(2);
const green = paint(32);
const red = paint(31);
const cyan = paint(36);
const usd = (cents) => `USD ${(cents / 100).toFixed(2)}`;
const say = (text = '') => console.log(text);

let failures = 0;
function check(ok, text) {
  if (!ok) failures++;
  say(`  ${ok ? green('√') : red('×')} ${text}`);
}

const input = process.stdin.isTTY
  ? createInterface({ input: process.stdin, output: process.stdout })
  : null;
const pause = async (text = 'Press Enter to continue') => {
  if (input) await input.question(dim(`\n  ${text} `));
};
async function scene(title, ...lines) {
  say(`\n${bold(cyan(title))}`);
  for (const line of lines) say(`  ${line}`);
  say();
  await sleep(input ? 1500 : 0);
}

function run(command, args) {
  const result = spawnSync(command, args, { env, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')}\n${result.error ?? ''}${result.stdout}${result.stderr}`,
    );
  }
  return result.stdout.trim();
}
/** Runs SQL in the compose PostgreSQL and returns its bare output. */
const sql = (database, statement) =>
  run(
    'docker',
    `compose exec -T postgres psql -U bnpl -d ${database} -At -c`
      .split(' ')
      .concat(statement),
  );

async function call(method, path, { token, body, key } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body && { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
      ...(key && { 'idempotency-key': key }),
    },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
/** Like call(), for steps that must succeed. */
async function must(...args) {
  const res = await call(...args);
  if (res.status >= 400) {
    throw new Error(
      `${args[0]} ${args[1]} → ${res.status} ${JSON.stringify(res.body)}`,
    );
  }
  return res.body;
}
const login = async (email, password) =>
  (await must('POST', '/v1/auth/login', { body: { email, password } }))
    .accessToken;

async function startApp() {
  const log = openSync(LOG, 'w');
  const app = spawn(process.execPath, ['dist/main.js'], {
    env,
    stdio: ['ignore', log, log],
  });
  closeSync(log);
  for (let i = 0; i < 180; i++) {
    if (app.exitCode !== null) break;
    const ready = await fetch(`${BASE}/health/ready`).catch(() => null);
    if (ready?.ok) return app;
    await sleep(1000);
  }
  app.kill();
  throw new Error(
    `The API did not start:\n${readFileSync(LOG, 'utf8').slice(-2000)}`,
  );
}

async function tour() {
  const admin = await login('admin@bnpl.local', 'admin-demo-password');
  const merchants = await must('GET', '/v1/admin/merchants?status=ACTIVE', {
    token: admin,
  });
  const merchantId = (merchants.items ?? merchants)[0].id;
  const maria = {
    email: 'maria@example.com',
    password: 'maria-strong-password',
  };
  const { customerId } = await must('POST', '/v1/auth/register/customer', {
    body: {
      ...maria,
      fullName: 'María González',
      documentNumber: 'V-20111222',
    },
  });
  await must('PUT', `/v1/admin/customers/${customerId}/credit-line`, {
    token: admin,
    body: { limitCents: 45_000 },
  });
  const token = await login(maria.email, maria.password);
  const buy = (key) =>
    call('POST', '/v1/purchases', {
      token,
      key,
      body: { merchantId, totalCents: 10_000, installmentsCount: 3 },
    });
  const credit = () => must('GET', '/v1/me/credit-line', { token });

  say(`\n${bold('bnpl-core-api')}: a Buy Now, Pay Later backend`);
  await pause('Press Enter to start');

  await scene(
    '1. The app retries: 10 identical requests at once',
    'María buys for USD 100.00. Her phone sends the request 10 times',
    'with the same Idempotency-Key. USD 75.00 of it is financed.',
  );
  const key = randomUUID();
  const retries = await Promise.all(Array.from({ length: 10 }, () => buy(key)));
  const ids = new Set(
    retries.filter((r) => r.status === 201).map((r) => r.body.id),
  );
  check(ids.size === 1, `${retries.length} requests → ${ids.size} purchase`);
  const afterRetries = await credit();
  check(
    afterRetries.usedCents === 7_500,
    `Credit used: ${usd(afterRetries.usedCents)}`,
  );
  await pause();

  await scene(
    '2. Concurrency: 20 purchases, credit for 5',
    `She has ${usd(afterRetries.availableCents)} left. Each purchase needs USD 75.00.`,
    '20 different purchases arrive at the same time.',
  );
  const race = await Promise.all(
    Array.from({ length: 20 }, () => buy(randomUUID())),
  );
  const accepted = race.filter((r) => r.status === 201).length;
  const refused = race.filter(
    (r) => r.body?.code === 'INSUFFICIENT_CREDIT',
  ).length;
  check(accepted === 5, `${accepted} accepted`);
  check(refused === 15, `${refused} refused: INSUFFICIENT_CREDIT`);
  const afterRace = await credit();
  check(
    afterRace.availableCents === 0,
    `Credit left: ${usd(afterRace.availableCents)}`,
  );
  await pause();

  await scene(
    '3. The processor charges, but its response is lost',
    'María pays USD 5.00 at a time until a response goes missing.',
  );
  let lost;
  for (let i = 1; i <= 30 && !lost; i++) {
    const payment = await must('POST', '/v1/payments', {
      token,
      key: randomUUID(),
      body: { amountCents: 500 },
    });
    say(`  Payment ${i}: ${payment.status}`);
    if (payment.status === 'REQUIRES_RETRY') lost = payment;
  }
  if (!lost) throw new Error('No response was lost this time. Run it again.');
  say(dim('  Charged or not? The API cannot know, so it retries safely...'));
  for (let i = 0; i < 90; i++) {
    lost = await must('GET', `/v1/payments/${lost.id}`, { token });
    if (['SUCCEEDED', 'FAILED'].includes(lost.status)) break;
    await sleep(1000);
  }
  check(
    lost.status === 'SUCCEEDED',
    `${lost.status} after ${lost.attempts} attempts`,
  );
  const charges = Number(
    sql(
      'bnpl_demo',
      `SELECT count(*) FROM processor_transactions WHERE reference = '${lost.id}'`,
    ),
  );
  check(charges === 1, `Charges at the processor: ${charges}`);
  await pause();

  await scene(
    '4. Reconciliation: a customer paid and we never knew',
    'Every retry of her payment failed, so our books say FAILED.',
    'The processor did charge her.',
  );
  const ghost = await login('ghost@bnpl.local', 'ghost-demo-password');
  const ghostPayment = async () => {
    const page = await must('GET', '/v1/me/payments', { token: ghost });
    return (page.items ?? page)[0];
  };
  const before = await ghostPayment();
  say(`  Before: ${usd(before.amountCents)} ${red(before.status)}`);
  const businessDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Caracas',
  }).format(new Date());
  const result = await must('POST', '/v1/admin/jobs/reconciliation/run', {
    token: admin,
    body: { businessDate },
  });
  say(
    `  Reconciled ${result.businessDate}: ${result.matched} matched, ${result.autoResolved} fixed`,
  );
  const after = await ghostPayment();
  check(
    before.status === 'FAILED' && after.status === 'SUCCEEDED',
    `After: ${usd(after.amountCents)} ${after.status}`,
  );
  await pause();

  await scene(
    '5. After all that, do the books balance?',
    'Every purchase and payment above was booked as double entry.',
  );
  const { totals } = await must('GET', '/v1/admin/ledger/balances', {
    token: admin,
  });
  say(`  Debits:  ${usd(totals.debitsCents)}`);
  say(`  Credits: ${usd(totals.creditsCents)}`);
  check(
    totals.balanced && totals.debitsCents === totals.creditsCents,
    'Balanced to the cent',
  );
  say(`\n${dim('github.com/ArielArrillaga/bnpl-core-api')}\n`);
}

let app;
try {
  say(dim('Preparing the demo (this can take a minute or two)...'));
  run('docker', ['compose', 'up', '-d', '--wait', 'postgres']);
  sql('postgres', 'DROP DATABASE IF EXISTS bnpl_demo WITH (FORCE)');
  sql('postgres', 'CREATE DATABASE bnpl_demo');
  run(process.execPath, ['dist/scripts/migrate.js']);
  run(process.execPath, ['dist/seeds/seed.js']);
  app = await startApp();
  if (input) console.clear();
  await tour();
} catch (error) {
  failures++;
  console.error(red(`\n${error.message}`));
} finally {
  input?.close();
  app?.kill();
}
process.exitCode = failures > 0 ? 1 : 0;
