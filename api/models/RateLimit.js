'use strict';

const mongoose = require('mongoose');

// One document per counted window. MongoDB removes them once `expiresAt` passes.
const rateLimitSchema = new mongoose.Schema({
  _id: String,
  count: { type: Number, default: 0 },
  expiresAt: { type: Date, expires: 0 }
});

module.exports = mongoose.model('RateLimit', rateLimitSchema);
