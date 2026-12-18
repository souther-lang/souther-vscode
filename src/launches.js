// Which language client is the one running, from the moment a start is asked for until its server
// has ended. This module does not import the vscode API, so the rules are testable without an
// editor.
//
// Each start is a launch. A launch settles what to run each time, from the jar and the settings as
// they are then, and owns the client it makes until the client's server has ended. A newer start
// supersedes the launch before it at once, whatever that launch is waiting on — a probe, a question
// the user may never answer, the client's handshake — so a restart is never held up by one, and the
// superseded start answers then. A superseded launch says nothing more, makes no client if it has
// none yet, and abandons the one it has: the client says nothing more and its server is ended. A
// launch makes its client only once no launch holds one, so two never run at once.
//
// A client never starts a server again by itself. When the server of the current launch goes away
// after it ran, a new launch is started as any start is, unless servers went away too often lately.

'use strict';

/** Why a launch makes no client, said to the user. */
class Refusal extends Error {}

/** A server that went away more than this often within `WINDOW` milliseconds is not started again. */
const RESTARTS = 4;
const WINDOW = 3 * 60 * 1000;

class Launches {
  /**
   * `prepare(live)` settles what to launch and answers with `{ client, ready }`: a function making
   * a client, given `{ wentAway }` to call once its server has gone after it ran, and what to say
   * once it runs. It throws a Refusal to say why there is none, and answers undefined when `live()`
   * turned false while it waited; it says nothing once `live()` is false. `say` has
   * `starting(reason)`, `failed(reason)` and `ready(detail)`. A client has `start()` and
   * `abandon()`; `abandon()` makes it say nothing more and ends the server it has, whatever state
   * it is in, answering once that has ended and never failing. `now()` tells the time in
   * milliseconds; `patience` is how long a server may take to end before it is said not to.
   */
  constructor({ prepare, say, now = Date.now, patience = 5000 }) {
    this.prepare = prepare;
    this.say = say;
    this.now = now;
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
    let plan;
    try {
      plan = await this.prepare(live);
    } catch (error) {
      failed(error instanceof Refusal ? error.message : `the language server did not start: ${error.message}`);
      return;
    }
    if (!plan) {
      return;
    }
    await this.freed();
    // Superseded while it prepared or while the clients before it ended: it makes none.
    if (!live()) {
      return;
    }
    let client;
    try {
      client = plan.client({
        wentAway: () => {
          if (live()) this.startAgain(wentAway);
        },
      });
    } catch (error) {
      failed(`the language server did not start: ${error.message}`);
      return;
    }
    this.holding.add(launch);
    launch.superseded.then(() => {
      // Until its server has ended the launch holds it and no client is made after it. One that
      // has not ended in a while is said to, whichever launch is current, since nothing starts.
      const late = setTimeout(() => {
        this.say.failed('the language server has not ended, and none starts until it has; end its java process');
      }, this.patience);
      return client.abandon().then(() => {
        clearTimeout(late);
        this.holding.delete(launch);
        launch.release();
      });
    });
    try {
      await client.start();
    } catch (error) {
      failed(`the language server did not start: ${error.message}`);
      return;
    }
    if (live()) {
      this.say.ready(plan.ready);
    }
  }

  /** The current launch's server went away after it ran, at `now()`; servers before it went away at `before`. */
  startAgain(before) {
    const now = this.now();
    const lately = [...before, now].filter((time) => now - time < WINDOW);
    if (lately.length > RESTARTS) {
      this.say.failed(`the language server stopped ${lately.length} times in ${WINDOW / 60000} minutes; see the output`);
      return;
    }
    this.say.starting('The Souther language server stopped; starting it again');
    this.replace(lately);
  }
}

class Launch {
  constructor() {
    this.superseded = new Promise((resolve) => { this.supersede = resolve; });
    this.released = new Promise((resolve) => { this.release = resolve; });
  }
}

module.exports = { Launches, Refusal, RESTARTS, WINDOW };
