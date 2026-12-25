// @ts-check
'use strict';

const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const STARTER_PACK_SCHEMA_DEFINITION = {
  key: {
    type: String,
    unique: true,
    required: true,
    trim: true
  },
  version: {
    type: Number,
    required: true
  },
  label: {
    type: String,
    required: true,
    trim: true
  },
  rootBoardId: {
    type: String,
    required: true,
    trim: true
  },
  boards: {
    type: [Schema.Types.Mixed],
    required: true
  }
};

const starterPackSchema = new Schema(STARTER_PACK_SCHEMA_DEFINITION, {
  versionKey: false
});

const StarterPack = mongoose.model('StarterPack', starterPackSchema);

module.exports = StarterPack;
