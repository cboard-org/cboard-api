'use strict';

// Loaded by mocha before the test files (see .mocharc.json).
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server-core');
const nodemailerMock = require('nodemailer-mock');
const config = require('../config');

// Every later require('nodemailer') gets the mock, so no test sends email.
require.cache[require.resolve('nodemailer')].exports = nodemailerMock;

let mongoServer;

// Start a throwaway MongoDB for the run and point the app at it. The app
// connects when a test file first requires it, which is after this fixture.
exports.mochaGlobalSetup = async function () {
  mongoServer = await MongoMemoryServer.create({
    // The engine production servers use. For MongoDB 6 the library would
    // otherwise pick ephemeralForTest, which MongoDB 7 removed.
    instance: { storageEngine: 'wiredTiger' }
  });
  config.databaseUrl = mongoServer.getUri('cboard-api');
};

exports.mochaGlobalTeardown = async function () {
  await mongoose.disconnect();
  await mongoServer.stop();
};
