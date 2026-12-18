// Which language client is the one running, from the moment a start is asked for until its server
// has ended. This module does not import the vscode API, so the rules are testable without an
// editor.
//
// Each start is a launch. A launch waits until no launch holds a client, then settles what to run
// from the jar and the settings, and makes its client only while what it settled from still holds:
// a jar rebuilt while it waited on a question is read again. A newer start supersedes the launch
// before it at once, whatever that launch is waiting on — a server before it ending, a probe, a
// question the user may never answer, the client's handshake — so a restart is never held up by
// one, and the superseded start answers then. A superseded launch says nothing more and makes no
// client.
//
// A launch is done with its client once it is superseded, its client failed to start, or its server
// went away and is not started again. It then abandons the client, which says nothing more and ends
// its server, and holds it until the server has ended, so two never run at once. What the user is
// told is of the current launch alone: a server that is slow to end is said to be only to the launch
// it holds up.
//
// A client never starts a server again by itself. When the server of the current launch goes away
// after it ran, a new launch is started as any start is, unless servers went away too often lately.

'use strict';

/** Why a launch makes no client, said to the user. */
class Refusal extends Error {}

/** A server that went away more than this often within `WINDOW` milliseconds is not started again. */
const RESTARTS = 4;
const WINDOW = 3 * 60 * 1000;

/**
 * How often a launch settles what to run before it gives up on a jar that changes each time it is
 * read.
 */
const SETTLINGS = 3;

/** Runs `action` in `ms` milliseconds. */
function later(ms, action) {
  setTimeout(action, ms);
}

class Launches {
  /**
   * `prepare(live)` settles what to launch and answers with `{ client, ready, holds }`: a function
   * making a client, given `{ wentAway }` to call once its server has gone after it ran; what to say
   * once it runs; and a function telling whether what it was settled from still holds, asked just
   * before the client is made. It throws a Refusal to say why there is none, and answers undefined
   * when `live()` turned false while it waited; it says nothing once `live()` is false. `say` has
   * `starting(reason)`, `failed(reason)` and `ready(detail)`. A client has `start()` and
   * `abandon()`; `abandon()` makes it say nothing more and ends the server it has, whatever state
   * it is in, answering once that has ended and never failing. `now()` tells the time in
   * milliseconds, and `after(ms, action)` runs an action later; `patience` is how long a server may
   * take to end before it is said not to.
   */
  constructor({ prepare, say, now = Date.now, after = later, patience = 5000 }) {
    this.prepare = prepare;
    this.say = say;
    this.now = now;
    this.after = after;
    this.patience = patience;
    this.current = undefined;
    /** The launches that hold a client, each until the client's server has ended. */
    this.holding = new Set();
  }

  /**
   * Starts a launch in place of the current one. Answers when it runs, has made no client, or has
   * been superseded, whichever comes first.
   */
  start() {
    return this.replace([]);
  }

  /** Supersedes the current launch with none; answers once no client's server runs. */
  stop() {
    const previous = this.current;
    this.current = undefined;
    previous?.supersede();
    return this.freed();
  }

  /** Answers once no launch that holds a client now still does. */
  freed() {
    return Promise.all([...this.holding].map((launch) => launch.released)).then(() => {});
  }

  /** Starts a launch in place of the current one; servers before it went away at `wentAway`. */
  replace(wentAway) {
    const previous = this.current;
    const launch = new Launch();
    this.current = launch;
    previous?.supersede();
    return Promise.race([this.run(launch, wentAway), launch.superseded]);
  }

  async run(launch, wentAway) {
    const live = () => this.current === launch;
    const failed = (reason) => {
      if (live()) this.say.failed(reason);
    };
    await this.freedFor(live);
    // Superseded while the clients before it ended: it makes none.
    if (!live()) {
      return;
    }
    let plan;
    for (let settled = 0; !plan?.holds(); settled++) {
      if (settled === SETTLINGS) {
        failed(`the language server jar changed each of the ${SETTLINGS} times it was read; start it again once it is built`);
        return;
      }
      try {
        plan = await this.prepare(live);
      } catch (error) {
        failed(error instanceof Refusal ? error.message : `the language server did not start: ${error.message}`);
        return;
      }
      // Superseded while it prepared: it makes none.
      if (!plan || !live()) {
        return;
      }
    }
    // From the question whether the plan holds to the server's process, nothing is waited on.
    let client;
    try {
      client = plan.client({
        wentAway: () => {
          if (live()) this.startAgain(launch, wentAway);
        },
      });
    } catch (error) {
      failed(`the language server did not start: ${error.message}`);
      return;
    }
    this.hold(launch, client);
    try {
      await client.start();
    } catch (error) {
      failed(`the language server did not start: ${error.message}`);
      launch.done();
      return;
    }
    if (live()) {
      this.say.ready(plan.ready);
    }
  }

  /** Holds `client` for `launch` from now until the launch is done with it and its server has ended. */
  hold(launch, client) {
    this.holding.add(launch);
    launch.finished.then(() => {
      // Late once it has ended too, when no launch waits on it and so none is told.
      this.after(this.patience, launch.late);
      return client.abandon().then(() => {
        this.holding.delete(launch);
        launch.release();
      });
    });
  }

  /**
   * Answers once no launch that holds a client now still does, telling the user, while the launch
   * waiting is `live`, when one of them is slow to end.
   */
  async freedFor(live) {
    const held = [...this.holding];
    if (held.length === 0) {
      return;
    }
    let waiting = true;
    let said = false;
    Promise.race(held.map((launch) => launch.lateness)).then(() => {
      if (waiting && live()) {
        said = true;
        this.say.failed('the language server before this one has not ended, and none starts until it has; end its java process');
      }
    });
    await Promise.all(held.map((launch) => launch.released));
    waiting = false;
    if (said && live()) {
      this.say.starting();
    }
  }

  /**
   * The server of `launch`, the current one, went away after it ran, at `now()`; servers before it
   * went away at `before`.
   */
  startAgain(launch, before) {
    const now = this.now();
    const lately = [...before, now].filter((time) => now - time < WINDOW);
    if (lately.length > RESTARTS) {
      this.say.failed(`the language server stopped ${lately.length} times in ${WINDOW / 60000} minutes; see the output`);
      launch.done();
      return;
    }
    this.say.starting('The Souther language server stopped; starting it again');
    this.replace(lately);
  }
}

/**
 * One start. `superseded` settles once a newer start takes its place; `finished` once it is done
 * with its client, superseded or not; `lateness` once its server has been slow to end; `released`
 * once that server has ended.
 */
class Launch {
  constructor() {
    let supersede;
    let done;
    this.superseded = new Promise((resolve) => { supersede = resolve; });
    this.finished = new Promise((resolve) => { done = resolve; });
    this.lateness = new Promise((resolve) => { this.late = resolve; });
    this.released = new Promise((resolve) => { this.release = resolve; });
    this.done = done;
    this.supersede = () => {
      supersede();
      done();
    };
  }
}

module.exports = { Launches, Refusal, RESTARTS, SETTLINGS, WINDOW };
