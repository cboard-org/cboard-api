'use strict';

// CI reporter: prints the readable spec output to the job log and also
// writes the xunit XML file that CircleCI collects (mocha runs one reporter).
// Usage: mocha --reporter ./scripts/mocha-ci-reporter.js \
//   --reporter-option output=path/to/results.xml
const { reporters } = require('mocha');

class SpecAndXunit extends reporters.Spec {
  constructor(runner, options) {
    super(runner, options);
    this.xunit = new reporters.XUnit(runner, options);
  }

  // Mocha calls done() before exiting; forward it so the XML file is flushed.
  done(failures, fn) {
    this.xunit.done(failures, fn);
  }
}

module.exports = SpecAndXunit;
