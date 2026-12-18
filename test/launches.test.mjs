// Holds src/launches.js to its rules: a restart is never held up by a launch it supersedes, a
// superseded launch says nothing and keeps no client, two clients' servers never run at once, a
// client's server is ended whatever state the client is in, and a server that went away after it
// ran is started again from the same plan unless servers went away too often lately. Each case is
// the one that tells one of them apart.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Launches, RESTARTS, Refusal, WINDOW } from '../src/launches.js';

/** A promise and the functions that settle it. */
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** Lets every pending promise reaction run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * A client whose handshake ends when `handshake` settles, owning its server as src/client.js does:
 * `abandon()` ends the server a moment later, which fails a handshake not ended by then, and
 * `wentAway` is what it calls once its server has gone after it ran.
 */
class FakeClient {
  constructor(name, world, handshake, { wentAway }) {
    this.name = name;
    this.world = world;
    this.handshake = handshake;
    this.wentAway = wentAway;
  }

  async start() {
    this.gone = deferred();
    this.world.alive.add(this.name);
    this.world.most = Math.max(this.world.most, this.world.alive.size);
    try {
      await Promise.race([this.handshake, this.gone.promise]);
    } catch (error) {
      this.world.alive.delete(this.name);
      throw error;
    }
  }

  abandon() {
    return new Promise((resolve) => setImmediate(() => {
      this.gone?.reject(new Error('the server went away'));
      this.world.alive.delete(this.name);
      resolve();
    }));
  }
}

/**
 * Launches whose `prepare` answers from `plans`, one per start, and what they said; the time they
 * read is `world.time`.
 */
function launchesOf(plans) {
  const world = { alive: new Set(), most: 0, said: [], clients: {}, time: 0 };
  const launches = new Launches({
    prepare: (live) => plans.shift()(live, world),
    now: () => world.time,
    say: {
      starting: () => world.said.push('starting'),
      failed: (reason) => world.said.push(`failed ${reason}`),
      ready: (detail) => world.said.push(`ready ${detail}`),
    },
  });
  return { launches, world };
}

/**
 * A plan for clients called `name`, which `world.clients` holds by its name once one is made: the
 * last one, when the plan makes more than one.
 */
const runs = (name, handshake = Promise.resolve()) => async (live, world) => ({
  client: (owner) => {
    world.clients[name] = new FakeClient(name, world, handshake, owner);
    return world.clients[name];
  },
  ready: name,
});

const never = () => new Promise(() => {});

/** Lets a start in place of a client that ran finish: abandoning that client takes a turn. */
const restarted = async () => {
  await settle();
  await settle();
};

describe('Launches', { timeout: 1000 }, () => {
  it('starts again past launches waiting on a question, which then say nothing and make no client', async () => {
    const question = deferred();
    const { launches, world } = launchesOf([
      async () => {
        await question.promise;
        throw new Refusal('no Java was found');
      },
      async (live, world) => {
        await question.promise;
        return runs('superseded')(live, world);
      },
      runs('third'),
    ]);
    launches.start();
    launches.start();
    await launches.start();
    question.resolve();
    await settle();
    assert.deepEqual([[...world.alive], world.most, world.said], [['third'], 1, ['ready third']]);
  });

  it('makes a client only once no launch holds one, the ones superseded at once too', async () => {
    const { launches, world } = launchesOf([runs('first'), runs('second'), runs('third')]);
    await launches.start();
    launches.start();
    await launches.start();
    await settle();
    assert.deepEqual([[...world.alive], world.most, launches.holding.size], [['third'], 1, 1]);
  });

  it('ends the server of a client whose handshake never ends, and starts the next one', async () => {
    const { launches, world } = launchesOf([runs('first', never()), runs('second')]);
    launches.start();
    await settle();
    await launches.start();
    await settle();
    assert.deepEqual([[...world.alive], world.most, world.said], [['second'], 1, ['ready second']]);
  });

  it('does not call ready for a superseded client whose handshake ended as it was abandoned', async () => {
    const handshake = deferred();
    const { launches, world } = launchesOf([runs('first', handshake.promise), runs('second')]);
    const first = launches.start();
    await settle();
    const second = launches.start();
    handshake.resolve();
    await Promise.all([first, second]);
    await settle();
    assert.deepEqual([[...world.alive], world.most, world.said], [['second'], 1, ['ready second']]);
  });

  it('says a client failed to start only while it is the current one', async () => {
    const refused = Promise.reject(new Error('no'));
    refused.catch(() => {});
    const first = deferred();
    const { launches, world } = launchesOf([runs('first', first.promise), runs('second', refused)]);
    launches.start();
    await settle();
    await launches.start();
    first.reject(new Error('superseded'));
    await settle();
    assert.deepEqual(world.said, ['failed the language server did not start: no']);
  });

  it('starts again from the same plan the current server that went away, and only that one', async () => {
    const { launches, world } = launchesOf([runs('first'), runs('second')]);
    await launches.start();
    const { first } = world.clients;
    await launches.start();
    first.wentAway();
    world.clients.second.wentAway();
    await restarted();
    assert.deepEqual([[...world.alive], world.most, world.said],
      [['second'], 1, ['ready first', 'ready second', 'starting', 'ready second']]);
  });

  it(`gives up on servers that went away more than ${RESTARTS} times within the window, counting only those`, async () => {
    const { launches, world } = launchesOf([runs('server')]);
    await launches.start();
    // Four early ones, then one a window after the first, then four more: only the last five are
    // within a window of each other.
    const times = [0, 1, 2, 3, WINDOW, WINDOW + 1, WINDOW + 2, WINDOW + 3, WINDOW + 4];
    for (const time of times) {
      world.time = time;
      world.clients.server.wentAway();
      await restarted();
    }
    assert.deepEqual(world.said, [
      'ready server',
      ...times.slice(0, -1).flatMap(() => ['starting', 'ready server']),
      `failed the language server stopped ${RESTARTS + 1} times in 3 minutes; see the output`,
    ]);
  });

  it('stops at once while a launch waits on a question, and once its server has ended while one runs', async () => {
    const waiting = launchesOf([never]);
    waiting.launches.start();
    await waiting.launches.stop();
    const { launches, world } = launchesOf([runs('first')]);
    await launches.start();
    await launches.stop();
    assert.deepEqual([...world.alive], []);
  });
});
