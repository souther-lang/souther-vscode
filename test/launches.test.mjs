// Holds src/launches.js to its rules: a restart is never held up by a launch it supersedes, a
// superseded launch says nothing and makes no client, two clients' servers never run at once, a
// launch settles what to run only once the servers before it have ended and makes its client only
// while that still holds, a client is abandoned once its launch is done with it — superseded, failed
// to start, or given up on — and held until its server has ended, every start answers, what the
// user is told is of the current launch, and a server that went away after it ran is started again,
// settling what to run anew, unless servers went away too often lately. Each case is the one that
// tells one of them apart.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Launches, RESTARTS, Refusal, SETTLINGS, WINDOW } from '../src/launches.js';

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
 * `abandon()` ends the server a moment later, or when `endsAt` settles if it is given, which fails a
 * handshake not ended by then, and `wentAway` is what it calls once its server has gone after it ran.
 */
class FakeClient {
  constructor(name, world, handshake, endsAt, { wentAway }) {
    this.name = name;
    this.world = world;
    this.handshake = handshake;
    this.endsAt = endsAt;
    this.wentAway = wentAway;
    this.abandoned = false;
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

  async abandon() {
    this.abandoned = true;
    await (this.endsAt ?? settle());
    this.gone?.reject(new Error('the server went away'));
    this.world.alive.delete(this.name);
  }
}

/**
 * Launches whose `prepare` answers from `plans`, one per launch that settles what to run, and what
 * they said; the time they read is `world.time`, and what they run later runs on `world.lapse()`.
 */
function launchesOf(plans) {
  const world = { alive: new Set(), most: 0, said: [], clients: {}, time: 0, prepared: 0, pending: [] };
  world.lapse = () => world.pending.splice(0).forEach((action) => action());
  const launches = new Launches({
    prepare: (live) => {
      world.prepared++;
      return plans.shift()(live, world);
    },
    now: () => world.time,
    after: (ms, action) => world.pending.push(action),
    say: {
      starting: (reason) => world.said.push(reason ? `starting ${reason}` : 'starting'),
      failed: (reason) => world.said.push(`failed ${reason}`),
      ready: (detail) => world.said.push(`ready ${detail}`),
    },
  });
  return { launches, world };
}

/**
 * A plan for a client called `name`, which `world.clients` holds by its name once it is made: its
 * handshake ends when `handshake` settles, its server ends when `endsAt` settles once abandoned, and
 * the plan holds while `holds()` says so.
 */
const runs = (name, { handshake = Promise.resolve(), endsAt, holds = () => true } = {}) => async (live, world) => ({
  client: (owner) => {
    world.clients[name] = new FakeClient(name, world, handshake, endsAt, owner);
    return world.clients[name];
  },
  ready: name,
  holds,
});

const never = () => new Promise(() => {});

/** Lets a start in place of a client that ran finish: abandoning that client takes turns. */
const restarted = async () => {
  for (let turn = 0; turn < 4; turn++) await settle();
};

const RESTARTING = 'starting The Souther language server stopped; starting it again';
const HELD_UP = 'failed the language server before this one has not ended, and none starts until it has; end its java process';

describe('Launches', { timeout: 1000 }, () => {
  it('starts again past launches waiting on a question, which answer then, and later say nothing and make no client', async () => {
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
    const first = launches.start();
    await settle();
    const second = launches.start();
    await settle();
    await launches.start();
    await Promise.all([first, second]);
    question.resolve();
    await settle();
    assert.deepEqual([[...world.alive], world.most, world.said], [['third'], 1, ['ready third']]);
  });

  it('settles what to run only once no launch holds a client, and makes one only then', async () => {
    const end = deferred();
    const { launches, world } = launchesOf([runs('first', { endsAt: end.promise }), runs('second')]);
    await launches.start();
    const second = launches.start();
    await settle();
    const meanwhile = [world.prepared, [...world.alive]];
    end.resolve();
    await second;
    assert.deepEqual([meanwhile, world.prepared, [...world.alive], world.most], [[1, ['first']], 2, ['second'], 1]);
  });

  it('settles what to run again when it no longer holds as the client is to be made', async () => {
    const { launches, world } = launchesOf([runs('stale', { holds: () => false }), runs('fresh')]);
    await launches.start();
    assert.deepEqual([[...world.alive], world.said], [['fresh'], ['ready fresh']]);
  });

  it(`gives up on what to run when it no longer holds ${SETTLINGS} times over, and makes no client`, async () => {
    const stale = runs('stale', { holds: () => false });
    const { launches, world } = launchesOf(Array.from({ length: SETTLINGS + 1 }, () => stale));
    await launches.start();
    assert.deepEqual([world.prepared, [...world.alive], world.said], [SETTLINGS, [],
      [`failed the language server jar changed each of the ${SETTLINGS} times it was read; start it again once it is built`]]);
  });

  it('ends the server of a client whose handshake never ends, and starts the next one', async () => {
    const { launches, world } = launchesOf([runs('first', { handshake: never() }), runs('second')]);
    launches.start();
    await settle();
    await launches.start();
    assert.deepEqual([[...world.alive], world.most, world.said], [['second'], 1, ['ready second']]);
  });

  it('does not call ready for a superseded client whose handshake ended as it was abandoned', async () => {
    const handshake = deferred();
    const { launches, world } = launchesOf([runs('first', { handshake: handshake.promise }), runs('second')]);
    const first = launches.start();
    await settle();
    const second = launches.start();
    handshake.resolve();
    await Promise.all([first, second]);
    assert.deepEqual([[...world.alive], world.most, world.said], [['second'], 1, ['ready second']]);
  });

  it('says a client failed to start only while it is the current one, and lets go of it either way', async () => {
    const refused = Promise.reject(new Error('no'));
    refused.catch(() => {});
    const first = deferred();
    const { launches, world } = launchesOf([runs('first', { handshake: first.promise }), runs('second', { handshake: refused })]);
    launches.start();
    await settle();
    await launches.start();
    first.reject(new Error('superseded'));
    await restarted();
    assert.deepEqual([world.said, world.clients.second.abandoned, launches.holding.size],
      [['failed the language server did not start: no'], true, 0]);
  });

  it('starts again the current server that went away, settling what to run anew, and only that one', async () => {
    const { launches, world } = launchesOf([runs('first'), runs('second'), runs('again')]);
    await launches.start();
    const { first } = world.clients;
    await launches.start();
    first.wentAway();
    world.clients.second.wentAway();
    await restarted();
    assert.deepEqual([[...world.alive], world.most, world.said],
      [['again'], 1, ['ready first', 'ready second', RESTARTING, 'ready again']]);
  });

  it('says a client that could not be made did not start, and holds nothing', async () => {
    const { launches, world } = launchesOf([async () => ({ client: () => { throw new Error('no client'); }, ready: 'never', holds: () => true })]);
    await launches.start();
    assert.deepEqual([world.said, launches.holding.size], [['failed the language server did not start: no client'], 0]);
  });

  it('tells the launch held up by a server slow to end, then starts it once that has ended', async () => {
    const end = deferred();
    const { launches, world } = launchesOf([runs('slow', { endsAt: end.promise }), runs('next')]);
    await launches.start();
    const next = launches.start();
    await settle();
    world.lapse();
    await settle();
    const meanwhile = [...world.alive];
    end.resolve();
    await next;
    assert.deepEqual([meanwhile, [...world.alive], world.said], [['slow'], ['next'], ['ready slow', HELD_UP, 'starting', 'ready next']]);
  });

  it('tells of a server slow to end only the current one of the launches it holds up', async () => {
    const end = deferred();
    const { launches, world } = launchesOf([runs('slow', { endsAt: end.promise }), runs('next')]);
    await launches.start();
    launches.start();
    await settle();
    const next = launches.start();
    await settle();
    world.lapse();
    await settle();
    end.resolve();
    await next;
    assert.deepEqual(world.said, ['ready slow', HELD_UP, 'starting', 'ready next']);
  });

  it('tells a launch that comes while a server is late at once, and only the current one that it has ended', async () => {
    const end = deferred();
    const { launches, world } = launchesOf([runs('slow', { endsAt: end.promise }), runs('next')]);
    await launches.start();
    launches.start();
    await settle();
    world.lapse();
    await settle();
    const next = launches.start();
    await settle();
    end.resolve();
    await next;
    assert.deepEqual(world.said, ['ready slow', HELD_UP, HELD_UP, 'starting', 'ready next']);
  });

  it('tells the launch after a server nothing once that server has ended, though it took long', async () => {
    const { launches, world } = launchesOf([runs('first'), runs('next')]);
    await launches.start();
    await launches.start();
    world.lapse();
    await settle();
    assert.deepEqual(world.said, ['ready first', 'ready next']);
  });

  it('tells no launch of a server slow to end that none waits on', async () => {
    const end = deferred();
    const { launches, world } = launchesOf([runs('slow', { endsAt: end.promise })]);
    await launches.start();
    const stopped = launches.stop();
    await settle();
    world.lapse();
    end.resolve();
    await stopped;
    assert.deepEqual([[...world.alive], world.said], [[], ['ready slow']]);
  });

  it(`gives up on servers that went away more than ${RESTARTS} times within the window, counting only those, and lets go of the last`, async () => {
    const { launches, world } = launchesOf(Array.from({ length: 10 }, () => runs('server')));
    await launches.start();
    // Four early ones, then one a window after the first, then four more: only the last five are
    // within a window of each other.
    const times = [0, 1, 2, 3, WINDOW, WINDOW + 1, WINDOW + 2, WINDOW + 3, WINDOW + 4];
    for (const time of times) {
      world.time = time;
      world.clients.server.wentAway();
      await restarted();
    }
    assert.deepEqual([world.said, world.clients.server.abandoned, launches.holding.size], [[
      'ready server',
      ...times.slice(0, -1).flatMap(() => [RESTARTING, 'ready server']),
      `failed the language server stopped ${RESTARTS + 1} times in 3 minutes; see the output`,
    ], true, 0]);
  });

  it('stops at once while a launch waits on a question, and once its server has ended while one runs', async () => {
    const waiting = launchesOf([never]);
    waiting.launches.start();
    await settle();
    await waiting.launches.stop();
    const { launches, world } = launchesOf([runs('first')]);
    await launches.start();
    await launches.stop();
    assert.deepEqual([...world.alive], []);
  });
});
