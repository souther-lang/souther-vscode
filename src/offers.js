// The offers to download a Java, one per major at a time, shared by every launch that needs that
// major while it is open. This module does not import the vscode API, so the rules are testable
// without an editor.

'use strict';

class Offers {
  /**
   * `ask(major, wanted, needed)` asks the user and downloads, answering with the java downloaded or
   * undefined: `wanted` says what the server needs, and `needed()` tells, once the user has
   * answered, whether a launch still waits on the offer. A question stays on the screen after the
   * launch that asked is superseded, so an answer given to it then downloads nothing.
   */
  constructor(ask) {
    this.ask = ask;
    /** The open offer of each major: its answer, and whether each launch waiting on it is live. */
    this.open = new Map();
  }

  /** The answer of the open offer for `major`, or of a new one, for a launch while it is `live`. */
  of(major, wanted, live) {
    let offer = this.open.get(major);
    if (!offer) {
      const lives = new Set();
      offer = { lives };
      offer.answer = Promise.resolve()
        .then(() => this.ask(major, wanted, () => [...lives].some((isLive) => isLive())))
        .finally(() => {
          if (this.open.get(major) === offer) this.open.delete(major);
        });
      this.open.set(major, offer);
    }
    offer.lives.add(live);
    return offer.answer;
  }
}

module.exports = { Offers };
