// @ts-check
const fs = require('fs');
const path = require('path');

/**
 * @typedef {Object} StarterPackSeed
 * @property {string} key
 * @property {number} version
 * @property {string} label
 * @property {string} rootBoardId
 * @property {unknown[]} boards
 */

/**
 * @typedef {Object} StoredStarterPack
 * @property {number} version
 * @property {string} label
 * @property {string} rootBoardId
 * @property {unknown[]} boards
 * @property {(path: string) => void} markModified
 * @property {() => Promise<StoredStarterPack>} save
 */

/**
 * @typedef {Object} StarterPackModel
 * @property {(filter: { key: string }) => Promise<StoredStarterPack | null>} findOne
 * @property {(doc: StarterPackSeed) => Promise<unknown>} create
 */

const StarterPack = /** @type {StarterPackModel} */ (
  require('../api/models/StarterPack')
);

const PACKS_DIR = path.join(__dirname, 'starter-packs');

/**
 * @returns {StarterPackSeed[]}
 */
function readStarterPackFiles() {
  return fs
    .readdirSync(PACKS_DIR)
    .filter(name => name.endsWith('.json'))
    .sort()
    .map(name => {
      const parsed = JSON.parse(
        fs.readFileSync(path.join(PACKS_DIR, name), 'utf8')
      );
      return /** @type {StarterPackSeed} */ (parsed);
    });
}

async function seedStarterPacks() {
  const packs = readStarterPackFiles();
  for (const pack of packs) {
    const existing = await StarterPack.findOne({ key: pack.key });
    if (!existing) {
      await StarterPack.create(pack);
      console.log(`>>> starter pack ${pack.key} v${pack.version} created <<<`);
      continue;
    }
    if (pack.version > existing.version) {
      existing.version = pack.version;
      existing.label = pack.label;
      existing.rootBoardId = pack.rootBoardId;
      existing.boards = pack.boards;
      existing.markModified('boards');
      await existing.save();
      console.log(
        `>>> starter pack ${pack.key} updated to v${pack.version} <<<`
      );
    }
  }
}

module.exports = seedStarterPacks;
