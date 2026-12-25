'use strict';

var mongoose = require('mongoose');
var config = require('./config');
const seeds = require('./seeds');

mongoose.connect(config.databaseUrl);
mongoose.connection.on('connected', () => {
  console.log('Connected to ' + config.env + ' database ');
  seeds();
});
mongoose.connection.on('error', err =>
  console.log('Database connection error: ' + err)
);
mongoose.connection.on('disconnected', () =>
  console.log('Disconnected from database')
);

// Mongoose 7+ no longer accepts a callback in close().
process.on('SIGINT', async () => {
  try {
    await mongoose.connection.close();
    console.log('Finished App and disconnected from database');
  } finally {
    process.exit(0);
  }
});

module.exports = mongoose.connection;
