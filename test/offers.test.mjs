// Holds src/offers.js to its rules: the launches that need a major while its offer is open share
// one question, an answer given once none of them is live any more downloads nothing, and the next
// launch after an offer has ended is asked again.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Offers } from '../src/offers.js';

/**
 * Offers whose questions are answered by hand: `asked` holds each question as it is put, with
 * `answer()`, which downloads when the offer is still needed.
 */
function offersOf() {
  const asked = [];
  const offers = new Offers((major, wanted, needed) => new Promise((resolve) => {
    asked.push({ major, wanted, answer: () => resolve(needed() ? `/jre-${major}/bin/java` : undefined) });
  }));
  return { offers, asked };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('Offers', () => {
  it('asks once for the launches that need a major while its offer is open, and answers each of them', async () => {
    const { offers, asked } = offersOf();
    const answers = [offers.of(25, 'Java 25', () => true), offers.of(25, 'Java 25', () => true)];
    await settle();
    asked[0].answer();
    assert.deepEqual([asked.length, await Promise.all(answers)], [1, ['/jre-25/bin/java', '/jre-25/bin/java']]);
  });

  it('downloads nothing for an answer given once no launch waiting on it is live, and for one while any is', async () => {
    const { offers, asked } = offersOf();
    let first = true;
    let second = true;
    const gone = offers.of(25, 'Java 25', () => first);
    const kept = offers.of(26, 'Java 26', () => first);
    offers.of(26, 'Java 26', () => second);
    await settle();
    first = false;
    asked[0].answer();
    asked[1].answer();
    assert.deepEqual([await gone, await kept], [undefined, '/jre-26/bin/java']);
  });

  it('asks a launch again once the offer before it has ended', async () => {
    const { offers, asked } = offersOf();
    const first = offers.of(25, 'Java 25', () => true);
    await settle();
    asked[0].answer();
    await first;
    offers.of(25, 'Java 25', () => true);
    await settle();
    assert.equal(asked.length, 2);
  });
});
