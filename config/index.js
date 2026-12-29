const path = require('path');
require('dotenv').config({
  path: path.resolve(__dirname, '../.env.development'),
  quiet: true
});

const development = require('./env/development');
const production = require('./env/production');
const cbuilder = require('./cbuilder');

function getConfig() {
  return process.env.NODE_ENV === 'production' ? production : development;
}

/**
 * Expose
 */
module.exports = { ...getConfig(), cbuilder };
