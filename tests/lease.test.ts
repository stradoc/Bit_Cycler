import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEASE } from '../game/src/data/economy.ts';
import { emailById } from '../game/src/sim/mail.ts';
import { parseSave, saveText } from '../game/src/saveFile.ts';
import { billOn, cleanLease, ending, leaseOutcome, leaseOver, leaseTotal, nextPayment, owed, paymentAmount, paymentDays, payLease } from '../game/src/sim/lease.ts';
import { NEW_GAME, newCampaign, type Progress } from '../game/src/sim/progress.ts';
import { endDay, eventsOn, weekday } from '../game/src/sim/workday.ts';
import { timecard } from '../game/src/visual/asciiChart.ts';

// The lease: the campaign's goal. Six Fridays, each payment half again the
// last; what can't be paid carries over; after the last Friday the game ends.

const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

/** A game on `day` with `money`, and the lease as given. */
const at = (day: number, money: number, paid: number[] = []): Progress => ({ ...NEW_GAME, day, money, lease: { start: 1, paid } });

test('each payment is half again the last: $350 to $2,658, $7,274 in all', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(paymentAmount), [350, 525, 788, 1181, 1772, 2658]);
  assert.equal(leaseTotal(), 7274);
  assert.equal(LEASE.payments, 6);
});

test('payments fall on the six Fridays after the lease starts', () => {
  const days = paymentDays({ start: 1, paid: [] });
  assert.deepEqual(days, [5, 12, 19, 26, 33, 40]);
  for (const day of days) assert.equal(weekday(day), 'FRIDAY');
  // An old save's lease starts the day it's loaded: a Friday start waits for the next one.
  assert.equal(paymentDays({ start: 5, paid: [] })[0], 12);
});

test('a Friday ending pays the bill; any other day pays nothing', () => {
  assert.equal(payLease(at(4, 1000)).money, 1000, 'a Thursday');
  const paid = payLease(at(5, 1000));
  assert.equal(paid.money, 650);
  assert.deepEqual(paid.lease.paid, [350]);
  assert.equal(owed(paid.lease), 0);
  assert.deepEqual(nextPayment(paid.lease), { n: 2, day: 12, bill: 525 });
});

test("what the money can't cover carries over to the next Friday's bill", () => {
  const short = payLease(at(5, 200));
  assert.equal(short.money, 0);
  assert.deepEqual(short.lease.paid, [200]);
  assert.equal(owed(short.lease), 150);
  assert.equal(billOn(short.lease, 12), 525 + 150);
  assert.equal(billOn(short.lease, 11), undefined);
  // Catching up clears it.
  const caught = payLease({ ...short, day: 12, money: 1000 });
  assert.equal(caught.money, 1000 - 675);
  assert.equal(owed(caught.lease), 0);
  // No money at all pays nothing, and never goes below zero.
  assert.equal(payLease(at(5, 0)).money, 0);
  assert.equal(owed(payLease(at(5, 0)).lease), 350);
});

test('endDay pays the lease on a Friday, before the next morning', () => {
  const friday = { ...newCampaign(), day: 5, money: 500, board: [] };
  const { progress, timecard: card } = endDay(friday, seeded(3));
  assert.equal(progress.day, 6);
  assert.equal(progress.money, 150);
  assert.deepEqual(progress.lease.paid, [350]);
  assert.equal(card.day, 5);
  // A Monday's end pays nothing.
  assert.equal(endDay({ ...friday, day: 8 }, seeded(4)).progress.money, 500);
});

test('the game ends after the sixth Friday: in full, or still owing', () => {
  let progress = at(1, 0);
  const random = seeded(9);
  for (const day of paymentDays(progress.lease)) {
    assert.equal(leaseOver(progress.lease), false);
    progress = endDay({ ...progress, day, money: progress.money + 3000 }, random).progress;
  }
  assert.equal(leaseOver(progress.lease), true);
  assert.equal(nextPayment(progress.lease), undefined);
  assert.deepEqual(leaseOutcome(progress.lease), { paidInFull: true, paid: 7274, owed: 0, total: 7274 });
  const won = ending(progress);
  assert.equal(won.paidInFull, true);
  assert.equal(won.title, 'CONGRATULATIONS!');
  // Paying only half of each one ends owing the rest.
  const half = { start: 1, paid: [1, 2, 3, 4, 5, 6].map((n) => Math.floor(paymentAmount(n) / 2)) };
  const lost = leaseOutcome(half);
  assert.equal(lost.paidInFull, false);
  assert.equal(lost.owed, 7274 - lost.paid);
  const over = ending({ ...progress, lease: half });
  assert.equal(over.title, 'GAME OVER');
  assert.match(over.story, /\$[\d,]+/);
  for (const [label, value] of over.rows) assert.ok(label.length + value.length < 52, `${label} ${value}`);
});

test('the calendar marks every payment day to come with its bill, first in the day', () => {
  const progress = at(1, 0);
  assert.deepEqual(eventsOn(progress, 5)[0], { kind: 'lease', n: 1, bill: '$350' });
  // Every Friday to come is marked with its own amount; the next with what's carried over.
  assert.deepEqual(eventsOn(progress, 40)[0], { kind: 'lease', n: 6, bill: '$2,658' });
  assert.deepEqual(eventsOn(progress, 6), []);
  assert.deepEqual(eventsOn(at(6, 0, [100]), 12)[0], { kind: 'lease', n: 2, bill: '$775' });
  assert.deepEqual(eventsOn(at(6, 0, [100]), 19)[0], { kind: 'lease', n: 3, bill: '$788' });
  assert.deepEqual(eventsOn(at(6, 0, [100]), 5), [], 'nothing on a day gone by');
});

test("the timecard shows the lease on a Friday it's due", () => {
  assert.ok(timecard({ date: 'NOV 5', in: '9:00 AM', out: '5:00 PM', jobs: 2, late: 0, earned: '$400', lease: '$350' }).some((line) => /LEASE DUE NOW +\$350/.test(line)));
  assert.ok(!timecard({ date: 'NOV 4', in: '9:00 AM', out: '5:00 PM', jobs: 2, late: 0, earned: '$400' }).some((line) => /LEASE/.test(line)));
});

test("saves keep the lease; an old save's starts on the day it's loaded", () => {
  const progress = at(9, 100, [350]);
  assert.deepEqual(parseSave(saveText(progress, 0))?.progress.lease, { start: 1, paid: [350] });
  const { lease: _, ...old } = progress;
  assert.deepEqual(parseSave(saveText(old as Progress, 0))?.progress.lease, { start: 9, paid: [] });
  assert.deepEqual(cleanLease({ start: -3, paid: [350, 'x', -5, 1e12] }, 4), { start: 4, paid: [350, 0, 78800] });
  assert.deepEqual(cleanLease({ paid: [1, 2, 3, 4, 5, 6, 7, 8] }, 2).paid.length, LEASE.payments);
});

test('a new game gets the founder\'s email about the lease, with its numbers', () => {
  assert.ok(newCampaign().mail.some((mail) => mail.id === 'lease'));
  const body = emailById('lease')?.body.join(' ') ?? '';
  assert.match(body, /\$350/);
  assert.match(body, /6 payments/);
});
