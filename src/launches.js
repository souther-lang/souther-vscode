// Which language client is the one running, from the moment a start is asked for until its server
// has ended. This module does not import the vscode API, so the rules are testable without an
// editor.
//
// Each start is a launch, and a launch owns the client it makes until the client's server has
// ended. A newer start supersedes the launch before it at once, whatever that launch is waiting on
// — a probe, a question the user may never answer, the client's handshake — so a restart is never
// held up by one. A superseded launch says nothing more, makes no client if it has none yet, and
// abandons the one it has: the client says nothing more and its server is ended. A launch makes its
// client only once no launch holds one, so two never run at once.
//
// A client never starts a server again by itself. When the server of the current launch goes away
// after it ran, a new launch is started from the same plan, as any start is, unless servers went
// away too often lately.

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
   * it is in, answering once that has ended. `now()` tells the time in milliseconds.
   */
  constructor({ prepare, say, now = Date.now }) {
    this.prepare = prepare;
    this.say = say;
    this.now = now;
    this.current = undefined;
    /** The launches that hold a client, each until the client's server has ended. */
    this.holding = new Set();
  }

  /** Starts a launch in place of the current one; answers when it runs, or has made no client. */
  start() {
    return this.replace(undefined, []);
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

  /**
   * Starts a launch of `plan`, or of what `prepare` settles if there is none, in place of the
   * current one; `wentAway` holds when servers before it went away.
   */
  replace(plan, wentAway) {
    const previous = this.current;
    const launch = new Launch();
    this.current = launch;
    previous?.supersede();
    return this.run(launch, plan, wentAway);
  }

  async run(launch, given, wentAway) {
    const live = () => this.current === launch;
    let plan = given;
    if (!plan) {
      try {
        plan = await this.prepare(live);
      } catch (error) {
        if (live()) {
          this.say.failed(error instanceof Refusal ? error.message : `the language server did not start: ${error.message}`);
        }
        return;
      }
      if (!plan) {
        return;
      }
    }
    await this.freed();
    // Superseded while it prepared or while the clients before it ended: it makes none.
    if (!live()) {
      return;
    }
    const client = plan.client({
      wentAway: () => {
        if (live()) this.startAgain(plan, wentAway);
      },
    });
    this.holding.add(launch);
    launch.superseded
      .then(() => client.abandon())
      .then(() => {
        this.holding.delete(launch);
        launch.release();
      });
    try {
      await client.start();
    } catch (error) {
      if (live()) {
        this.say.failed(`the language server did not start: ${error.message}`);
      }
      return;
    }
    if (live()) {
      this.say.ready(plan.ready);
    }
  }

  /** The current launch's server went away after it ran, at `now()`; servers before it went away at `before`. */
  startAgain(plan, before) {
    const now = this.now();
    const lately = [...before, now].filter((time) => now - time < WINDOW);
    if (lately.length > RESTARTS) {
      this.say.failed(`the language server stopped ${lately.length} times in ${WINDOW / 60000} minutes; see the output`);
      return;
    }
    this.say.starting('The Souther language server stopped; starting it again');
    this.replace(plan, lately);
  }
}

class Launch {
  constructor() {
    this.superseded = new Promise((resolve) => { this.supersede = resolve; });
    this.released = new Promise((resolve) => { this.release = resolve; });
  }
}

module.exports = { Launches, Refusal, RESTARTS, WINDOW };
