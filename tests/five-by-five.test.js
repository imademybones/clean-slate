// 5×5 Restart – the brief's acceptance checks. The clock is fixed per test.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

let srv, browser;
before(async () => { srv = await h.startServer(); browser = await h.launch(); });
after(async () => { await browser.close(); srv.server.close(); });

const open = (time, opts = {}) => h.newPage(browser, srv.url, opts.worker || null, Object.assign({ programme: 'fx', time }, opts));
const goto = (page, view, c) => page.evaluate(([v, c]) => nav(v, c), [view, c || {}]);
const fxLogs = (page) => page.evaluate(() => JSON.parse(localStorage.cleanslate_fx_logs || '[]'));
const plan = (page, until) => page.evaluate((u) => fxPlan(u).map((p) => ({ date: p.date, day: fmtDay(p.date).slice(0, 3), w: p.workout.id, n: p.n,
  kg: Object.fromEntries(p.ex.map((x) => [x.e.lift, x.weight])), lp: p.lpOption })), until);

// Fill and tick every set of the session in progress (optionally failing some), add notes, finish.
async function doFx(page, opts = {}) {
  if (!(await page.locator('.ex-card').count())) { await page.click('.today-card'); await page.waitForSelector('.ex-card'); }
  if (opts.before) await opts.before();
  const cards = await page.locator('.ex-card').all();
  for (const card of cards) {
    const name = (await card.locator('.ex-exname').textContent()).replace('Leg Press option', '').trim();
    const rows = await card.locator('.rp-set:not(.fx-wu)').all();
    for (let i = 0; i < rows.length; i++) {
      if (opts.fail && opts.fail.includes(name) && i === rows.length - 1) { await rows[i].locator('input').nth(1).fill('3'); }
      if (opts.weight && opts.weight[name] != null && i === 0) await rows[i].locator('input').nth(0).fill(String(opts.weight[name]));
      await rows[i].locator('.rp-tick').click();
    }
  }
  if (opts.notes) await page.fill('#fx-notes', opts.notes);
  await page.click('#fbtn');
  await page.waitForSelector('#modal.open');
  const txt = await page.textContent('#modal-inner');
  await h.closeDone(page);
  return txt;
}

test('fresh install: 5×5 Restart is active; Thu 3 Dec is Workout A in Today and Week', async () => {
  const page = await open('2026-12-02T08:00:00');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.cleanslate_rp_state).activeProgram), '5x5-restart');
  assert.match(await page.textContent('.home-title'), /5×5/);
  const card = await page.textContent('.today-card');
  assert.match(card, /Rest Day/);
  assert.match(card, /starts Thu 3 Dec with Workout A/);
  assert.match(card, /Squat 40 · Bench 30 · Row 30 kg/);
  await goto(page, 'week');
  const rows = await page.locator('.wk-row').allTextContents();
  assert.match(rows[3], /Thu.*3.*Workout A · #1.*Squat 40 · Bench 30 · Row 30/);
  assert.match(rows[5], /Sat.*5.*Workout B · #2.*Squat 42.5 · OHP 20 · Deadlift 60/);
  assert.match(rows[1], /Rest/);
  await page.click('.top-bar .back-btn:last-child');   // next week
  const next = await page.locator('.wk-row').allTextContents();
  assert.match(next[1], /Tue.*8.*Workout A · #3.*Squat 45 · Bench 32.5 · Row 32.5/);
  assert.match(next[3], /Thu.*10.*Workout B · #4.*Squat 47.5 · OHP 22.5 · Deadlift 65/);

  const page2 = await open('2026-12-03T07:00:00');
  assert.match(await page2.textContent('.today-card'), /Today's session · Session 1 of 24[\s\S]*Workout A/);
  assert.deepEqual(page.errors, []); assert.deepEqual(page2.errors, []);
});

test('24 sessions in 8 weeks alternate A / B on Thu, Sat, Tue, 48 h+ apart', async () => {
  const page = await open('2026-12-02T08:00:00');
  const p = (await plan(page, '2027-01-26')).slice(0, 24);
  assert.equal(p.length, 24);
  assert.equal(p[0].date, '2026-12-03');
  assert.equal(p[23].date, '2027-01-26');
  p.forEach((s, i) => {
    assert.equal(s.w, i % 2 ? 'B' : 'A', 'session ' + (i + 1));
    assert.equal(s.n, i + 1);
    assert.equal(s.day, ['Thu', 'Sat', 'Tue'][i % 3]);
    if (i) assert.ok((new Date(s.date) - new Date(p[i - 1].date)) / 864e5 >= 2);
  });
  // deadlift goes up 5 kg a session, the rest 2.5 kg
  assert.equal(p[1].kg.deadlift, 60); assert.equal(p[3].kg.deadlift, 65);
  assert.equal(p[0].kg.squat, 40); assert.equal(p[1].kg.squat, 42.5);
  assert.deepEqual(page.errors, []);
});

test('logging advances the rotation; a missed day never skips a workout; warm-ups + notes are logged', async () => {
  const page = await open('2026-12-03T07:00:00');
  const done = await doFx(page, { notes: 'Felt easy, slept 8 h', before: async () => {
    const squat = page.locator('.ex-card').first();
    assert.equal(await squat.locator('.rp-grid-head').textContent(), 'SetkgReps', 'no RPE column');
    assert.equal(await squat.locator('.rp-set:not(.fx-wu)').first().locator('input').count(), 2);
    // squat 40: bar, then 30 kg; bench 30: just the bar (30 − 10 is the bar)
    assert.deepEqual(await squat.locator('.fx-wu .fx-wu-v:nth-child(2)').allTextContents(), ['20 kg · Bar', '30 kg']);
    assert.deepEqual(await page.locator('.ex-card').nth(1).locator('.fx-wu .fx-wu-v:nth-child(2)').allTextContents(), ['20 kg · Bar']);
    await squat.locator('.fx-wu .rp-tick').first().click();
    assert.match(await page.textContent('#fprog'), /^0 of 15 sets/, 'warm-ups are not work sets');
    // a new working weight moves the second warm-up with it
    await squat.locator('.rp-set:not(.fx-wu)').first().locator('input').first().fill('45');
    assert.deepEqual(await squat.locator('.fx-wu .fx-wu-v:nth-child(2)').allTextContents(), ['20 kg · Bar', '35 kg']);
    await squat.locator('.rp-set:not(.fx-wu)').first().locator('input').first().fill('40');
  } });
  assert.match(done, /Workout A Done/);
  assert.match(done, /all sets completed: yes/);
  assert.match(done, /Squat42.5 kg next/);
  let logs = await fxLogs(page);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].date, '2026-12-03');
  assert.equal(logs[0].workout, 'A');
  assert.equal(logs[0].allDone, true);
  assert.equal(logs[0].notes, 'Felt easy, slept 8 h');
  assert.equal('rpe' in logs[0].exercises[0].sets[0], false);
  assert.deepEqual(logs[0].exercises[0].warmups, [{ weight: 20, reps: 5, done: true }, { weight: 30, reps: 5, done: false }]);
  assert.deepEqual(logs[0].exercises.map((e) => e.sets[0].weight), [40, 30, 30]);
  assert.match(await page.textContent('.today-card'), /Workout A – done/);

  // Sat 5 Dec missed. Mon: no doubling up – B is still next, on Tue.
  await page.clock.setFixedTime(new Date('2026-12-07T08:00:00'));
  await goto(page, 'home');
  assert.match(await page.textContent('#app'), /Missed Sat 5 Dec\? Don't double up – Workout B is next/);
  assert.match(await page.textContent('.today-card'), /Next: Workout B · Tue 8 Dec/);
  const p = await plan(page, '2026-12-13');
  assert.deepEqual(p.map((s) => s.date + s.w), ['2026-12-08B', '2026-12-10A', '2026-12-12B']);
  assert.equal(p[0].n, 2);
  await goto(page, 'week', { off: -1 });
  assert.match((await page.locator('.wk-row').allTextContents())[5], /Missed/);

  await page.clock.setFixedTime(new Date('2026-12-08T08:00:00'));
  await goto(page, 'home');
  await doFx(page);
  logs = await fxLogs(page);
  assert.deepEqual(logs.map((l) => l.workout), ['A', 'B']);
  assert.equal(logs[1].exercises[0].sets[0].weight, 42.5, 'squat carries over from A to B');

  await goto(page, 'history');
  await page.waitForSelector('.hist-row');
  const hist = await page.textContent('#app');
  assert.match(hist, /5×5 · Workout B · #2/);
  assert.match(hist, /Notes: Felt easy, slept 8 h/);
  assert.match(hist, /All sets completed/);
  assert.deepEqual(page.errors, []);
});

test('failed lift repeats; two misses in a row drop it 10 %; other lifts keep progressing', async () => {
  const page = await open('2026-12-03T07:00:00');
  let txt = await doFx(page, { fail: ['Bench Press'] });
  assert.match(txt, /all sets completed: no/);
  assert.match(txt, /Bench Pressrepeat 30 kg/);
  assert.match(txt, /Barbell Row32.5 kg next/);
  await page.clock.setFixedTime(new Date('2026-12-05T08:00:00')); await goto(page, 'home');
  await doFx(page);   // B
  await page.clock.setFixedTime(new Date('2026-12-08T08:00:00')); await goto(page, 'home');
  txt = await doFx(page, { fail: ['Bench Press'] });
  assert.match(txt, /Bench Pressmissed twice → 27.5 kg \(−10%\)/);
  assert.match(txt, /Squat47.5 kg next/);
  await page.clock.setFixedTime(new Date('2026-12-10T08:00:00')); await goto(page, 'home');
  await doFx(page);   // B
  await page.clock.setFixedTime(new Date('2026-12-12T08:00:00')); await goto(page, 'home');
  txt = await doFx(page);
  assert.match(txt, /Bench Press30 kg next/, 'builds back up at the normal increment');
  await goto(page, 'progress');
  const prog = await page.textContent('#app');
  assert.match(prog, /5×5 lifts/);
  assert.match(prog, /Bench Press\s*Next 30 kg/);
  assert.equal(await page.locator('svg.wchart').count() >= 4, true, 'a chart per lift');
  assert.match(prog, /800 m running/);
  assert.deepEqual(page.errors, []);
});

test('starting weights and the leg press threshold are editable and recalculate future sessions', async () => {
  const page = await open('2026-12-02T08:00:00');
  await goto(page, 'manage');
  await page.fill('#fxw-squat', '60');
  await page.fill('#fxw-deadlift', '70');
  await page.fill('#fx-lpat', '65');
  await page.click('text=Save 5×5 settings');
  let p = await plan(page, '2026-12-12');
  assert.deepEqual(p.map((s) => s.kg.squat), [60, 62.5, 65, 67.5, 70]);
  assert.equal(p[1].kg.deadlift, 70);
  assert.deepEqual(p.map((s) => s.lp), [false, false, true, true, true], 'Leg Press option from 65 kg');
  // default threshold 80 kg
  await page.fill('#fx-lpat', '80');
  await page.click('text=Save 5×5 settings');
  p = await plan(page, '2026-12-31');
  assert.equal(p.find((s) => s.lp).kg.squat, 80);
  assert.ok(p.filter((s) => s.kg.squat < 80).every((s) => !s.lp));
  assert.deepEqual(page.errors, []);
});

test('leg press option at 80 kg: choose leg press, enter its first weight; other lifts unaffected', async () => {
  const page = await open('2026-12-03T07:00:00', { seed: { cleanslate_fx_state: JSON.stringify({ base: { squat: 80, 'bench-press': 30, 'barbell-row': 30, 'overhead-press': 20, deadlift: 60 } }) } });
  // a state without workouts falls back to the defaults
  assert.match(await page.textContent('.today-card'), /Leg Press option/);
  await page.click('.today-card');
  await page.waitForSelector('.ex-card');
  assert.match(await page.locator('.ex-card').first().textContent(), /Leg Press option[\s\S]*reached 80 kg/);
  await page.click('.fb-opt:has-text("Leg Press")');
  const first = page.locator('.ex-card').first();
  assert.match(await first.textContent(), /First leg press session/);
  assert.equal(await first.locator('.rp-set input').first().inputValue(), '', 'squat kg not converted');
  assert.deepEqual(await first.locator('.fx-wu .fx-wu-v:nth-child(2)').allTextContents(), ['0 kg · Empty sled'], 'second warm-up waits for a weight');
  await first.locator('.rp-set:not(.fx-wu) .rp-tick').first().click();
  assert.equal(await first.locator('.rp-set:not(.fx-wu).logged').count(), 0, 'needs a weight first');
  await first.locator('.rp-set:not(.fx-wu) input').first().fill('100');
  assert.deepEqual(await first.locator('.fx-wu .fx-wu-v:nth-child(2)').allTextContents(), ['0 kg · Empty sled', '90 kg']);
  const txt = await doFx(page, { weight: { 'Leg Press': 100 } });
  assert.match(txt, /Leg Press105 kg next/);
  assert.match(txt, /Bench Press32.5 kg next/);
  const st = await page.evaluate(() => fxReplay().lifts);
  assert.equal(st.squat.weight, 80, 'squat untouched');
  assert.equal(st['leg-press'].weight, 105);
  // the choice carries to the next session in the squat slot
  const p = await plan(page, '2026-12-06');
  assert.equal(p[0].kg['leg-press'], 105);
  assert.equal(p[0].kg['overhead-press'], 20);
  assert.deepEqual(page.errors, []);
});

test('workouts and schedule are editable in Manage like PPL', async () => {
  const page = await open('2026-12-02T08:00:00');
  await goto(page, 'manage');
  assert.equal(await page.locator('text=PPL workouts').count(), 0);
  assert.match(await page.textContent('#app'), /5×5 workouts[\s\S]*Workout A[\s\S]*Workout B/);
  await page.locator('.mrow:has-text("Workout B") .icon-btn:has-text("✎")').click();
  await page.fill('#fw-dur', '50');
  await page.click('text=Save Workout');
  await page.locator('.mrow:has-text("Workout B") .icon-btn:has-text("✎")').click();
  await page.locator('.mrow:has-text("Overhead Press") .icon-btn:has-text("✎")').click();
  await page.fill('#fe-rest', '240');
  await page.click('text=Save Exercise');
  const st = await page.evaluate(() => fxState());
  assert.equal(st.workouts[1].duration, 50);
  assert.equal(st.workouts[1].exercises[1].rest, 240);
  // move Wednesday into the schedule, Tue out
  await goto(page, 'manage');
  await page.locator('.sched-row').nth(1).locator('select').selectOption('rest');
  await page.locator('.sched-row').nth(2).locator('select').selectOption('train');
  const p = await plan(page, '2026-12-12');
  // Wed · Thu · Sat: Thu 10 is skipped to keep 48 h after Wed 9
  assert.deepEqual(p.map((s) => s.date + s.w), ['2026-12-03A', '2026-12-05B', '2026-12-09A', '2026-12-12B']);
  assert.match(await page.textContent('#app'), /back to back/);
  assert.deepEqual(page.errors, []);
});

test('switching back to the other programmes keeps their workouts and history; export/import + Airtable keep 5×5 logs', async () => {
  const worker = h.fakeWorker();
  const rsLog = { id: 1, date: '2026-11-02', program: 'run-strength', phase: 1, session: 'A', slot: 'gymA', skipped: [], sets: [{ exercise: 'rs-squat', variant: 'back-squat', weight: 60, reps: 5, rir: 2, done: true }] };
  const page = await open('2026-12-03T07:00:00', { worker, seed: { cleanslate_schema: '2', cleanslate_rs_logs: JSON.stringify([rsLog]), cleanslate_rp_state: JSON.stringify({ activeProgram: 'run-strength' }) } });
  assert.match(await page.textContent('.home-title'), /5×5/, 'existing phone switches to 5×5 on load');
  await doFx(page);
  await page.waitForFunction(() => !rpSyncing);
  await page.evaluate(() => rpSync());
  await page.waitForFunction(() => !rpSyncing);
  assert.ok(worker.store.some((r) => /"fx"/.test(r.fields.Log) && r.fields.WorkoutName === '5×5 · Workout A · #1'), 'backed up to Airtable');

  await goto(page, 'manage');
  await page.click('text=Run-Strength (Phases 1–2)');
  await goto(page, 'home');
  assert.match(await page.textContent('.home-title'), /RUN/);
  await goto(page, 'manage');
  await page.click('text=RP Recomp – 3-Day Full Body');
  await goto(page, 'home');
  assert.match(await page.textContent('.today-card'), /Day A/);
  await goto(page, 'manage');
  await page.click('text=PPL split');
  assert.match(await page.textContent('#app'), /PPL workouts/);
  await goto(page, 'history');
  await page.waitForSelector('.hist-row');
  const hist = await page.textContent('#app');
  assert.match(hist, /Gym A · Lower strength/);
  assert.match(hist, /5×5 · Workout A · #1/);
  await goto(page, 'manage');
  await page.click('text=5×5 Restart');
  await goto(page, 'home');
  assert.match(await page.textContent('.today-card'), /Workout A – done/);

  // a cleared phone gets the 5×5 log back from Airtable
  const fresh = await open('2026-12-04T07:00:00', { worker });
  await fresh.waitForFunction(() => JSON.parse(localStorage.cleanslate_fx_logs || '[]').length === 1);
  await goto(fresh, 'home');
  assert.match(await fresh.textContent('.today-card'), /Next: Workout B · Sat 5 Dec/);

  // export → import round trip keeps the 5×5 data
  const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportData())]);
  const data = JSON.parse(require('node:fs').readFileSync(await dl.path(), 'utf8')).data;
  assert.equal(JSON.parse(data.cleanslate_fx_logs).length, 1, JSON.stringify(Object.keys(data)));
  assert.ok(data.cleanslate_rs_logs && data.cleanslate_rp_state);
  const other = await open('2026-12-04T07:00:00');
  await other.setInputFiles('#import-file', await dl.path()).catch(async () => { await goto(other, 'manage'); await other.setInputFiles('#import-file', await dl.path()); });
  await other.waitForFunction(() => JSON.parse(localStorage.cleanslate_fx_logs || '[]').length === 1);
  await other.waitForSelector('.today-card');
  assert.equal(await other.evaluate(() => JSON.parse(localStorage.cleanslate_rs_logs).length), 1, 'Run-Strength history imported too');
  assert.match(await other.textContent('.today-card'), /Workout B/);
  assert.deepEqual(page.errors, []); assert.deepEqual(fresh.errors, []);
});
