var ObjectId = require('mongoose').Types.ObjectId;
const moment = require('moment');

const { paginatedResponse } = require('../helpers/response');
const { getORQuery } = require('../helpers/query');
const { assignSchemaFields } = require('../helpers/document');
const Board = require('../models/Board');
const { getCbuilderBoardbyId } = require('../helpers/cbuilder');
const {
  getOptionalUser,
  canAccessBoard,
  verifyToken
} = require('../helpers/auth');
const { processBase64Images, hasBase64Images } = require('../helpers/imageProcessor');

const {nev} = require('../mail');

const BLOB_CONTAINER_NAME = process.env.BLOB_CONTAINER_NAME || 'cblob';
// Upper bound on ids per /board/byids request. Guards against runaway clients
// (e.g. a copy-loop bug) without limiting any healthy user.
const MAX_BOARDS_BY_IDS = 3000;

module.exports = {
  createBoard: createBoard,
  listBoard: listBoard,
  deleteBoard: deleteBoard,
  getBoard: getBoard,
  updateBoard: updateBoard,
  getBoardsEmail: getBoardsEmail,
  getBoardsSync: getBoardsSync,
  getBoardsByIds: getBoardsByIds,
  getPublicBoards: getPublicBoards,
  reportPublicBoard: reportPublicBoard,
  getCbuilderBoard: getCbuilderBoard
};

async function createBoard(req, res) {
  const board = new Board(req.body);
  // Non-admins can only create boards they own.
  if (!req.user.isAdmin) {
    board.email = req.user.email;
  }
  board.lastEdited = moment().format();
  try {
    const savedBoard = await board.save();
    return res.status(200).json(savedBoard.toJSON());
  } catch (err) {
    return res.status(409).json({
      message: 'Error saving board',
      error: err.message
    });
  }
}

async function listBoard(req, res) {
  const { search = '' } = req.query;
  const searchFields = ['name', 'author', 'email'];
  const query =
    search && search.length ? getORQuery(searchFields, search, true) : {};

  const response = await paginatedResponse(Board, { query }, req.query);

  return res.status(200).json(response);
}

async function getBoardsEmail(req, res) {
  const email = req.swagger.params.email.value;

  if (!req.user.isAdmin && req.user.email !== email) {
    return res.status(403).json({
      message: "You are not authorized to get this user's boards."
    });
  }

  const { search = '' } = req.query;

  const searchFields = ['name', 'author'];
  const query =
    search && search.length ? getORQuery(searchFields, search, true) : {};

  const response = await paginatedResponse(
    Board,
    { query: { ...query, email } },
    req.query
  );

  return res.status(200).json(response);
}


async function getBoardsSync(req, res) {
  const email = req.swagger.params.email.value;

  if (!req.user.isAdmin && req.user.email !== email) {
    return res.status(403).json({
      message: "You are not authorized to get this user's boards."
    });
  }

  try {
    const boards = await Board.find({ email })
      .select('lastEdited')
      .lean()
      .exec();

    const data = boards.map(b => ({
      id: b._id,
      lastEdited: b.lastEdited
    }));

    return res.status(200).json({ total: data.length, data });
  } catch (err) {
    return res.status(500).json({
      message: 'Error getting boards for sync.',
      error: err.message
    });
  }
}

async function getBoardsByIds(req, res) {
  // Shape and non-empty are validated by swagger. The size cap is enforced
  // here because swagger does not validate array maxItems for request bodies.
  const { ids } = req.swagger.params.body.value;

  if (ids.length > MAX_BOARDS_BY_IDS) {
    return res.status(400).json({
      message: `ids cannot contain more than ${MAX_BOARDS_BY_IDS} items.`
    });
  }

  const validIds = ids.filter(id => ObjectId.isValid(id));
  if (!validIds.length) {
    return res.status(400).json({
      message: 'ids must contain at least one valid board id.'
    });
  }

  try {
    const query = { _id: { $in: validIds } };

    if (!req.user.isAdmin) {
      query.email = req.user.email;
    }

    const boards = await Board.find(query).lean().exec();

    // Normalize _id -> id and drop the Mongoose version key to match the toJSON() output 
    const data = boards.map(({ _id, __v, ...rest }) => ({ ...rest, id: _id }));

    return res.status(200).json({ total: data.length, data });
  } catch (err) {
    return res.status(500).json({
      message: 'Error getting boards by ids.',
      error: err.message
    });
  }
}

async function getPublicBoards(req, res) {
  const { search = '' } = req.query;
  const searchFields = ['name', 'author'];
  const query =
    search && search.length ? getORQuery(searchFields, search, true) : {};
  const response = await paginatedResponse(
    Board,
    { query: { ...query, isPublic: true, accessGateCode: null } },
    req.query
  );

  return res.status(200).json(response);
}

async function deleteBoard(req, res) {
  const id = req.swagger.params.id.value;
  try {
    const board = await Board.findById(id);
    // 404 instead of 403 for non-owners: the client logs the user out on any 403.
    if (!board || !canAccessBoard(board, req.user)) {
      return res.status(404).json({
        message: 'Board not found. Board Id: ' + id,
        error: 'Board not found.'
      });
    }
    await board.deleteOne();
    return res.status(200).json(board);
  } catch (err) {
    return res.status(404).json({
      message: 'Board not found. Board Id: ' + id,
      error: err.message
    });
  }
}

async function getBoard(req, res) {
  const id = req.swagger.params.id.value;
  //  Validate id
  if (!ObjectId.isValid(id)) {
    return res.status(404).json({
      message: 'Invalid ID for a Board. Board Id: ' + id
    });
  }
  try {
    const board = await Board.findOne({ _id: id });
    if (!board) {
      return res.status(404).json({
        message: 'Board does not exist. Board Id: ' + id
      });
    }
    if (!board.isPublic) {
      // 401, not 404, for callers without a valid token: clients older than
      // 1.40.0 delete their local copy of a board when this returns 404 during sync.
      if (!verifyToken(req, req.get('Authorization'))) {
        return res.status(401).json({
          message: 'Authentication required to access this board.'
        });
      }
      // 404 for authenticated non-owners hides that a private board exists.
      const user = await getOptionalUser(req);
      if (!canAccessBoard(board, user)) {
        return res.status(404).json({
          message: 'Board does not exist. Board Id: ' + id
        });
      }
    }
    return res.status(200).json(board.toJSON());
  } catch (err) {
    return res.status(500).json({
      message: 'Error getting board. ',
      error: err.message
    });
  }
}

async function updateBoard(req, res) {
  const id = req.swagger.params.id.value;
  let isLocalUpdateNeeded = false;

  try {
    const board = await Board.findOne({ _id: id });
    
    // 404 instead of 403 for non-owners: the client logs the user out on any 403.
    if (!board || !canAccessBoard(board, req.user)) {
      return res.status(404).json({
        message: 'Unable to find board. board Id: ' + id
      });
    }

    const updateData = { ...req.body };
    delete updateData.__v;
    // Only admins may reassign a board to another owner.
    if (!req.user.isAdmin) {
      delete updateData.email;
    }

    if (
      updateData.tiles &&
      Array.isArray(updateData.tiles) &&
      hasBase64Images(updateData.tiles)
    ) {
      try {
        const imageProcessResult = await processBase64Images(
          updateData.tiles,
          BLOB_CONTAINER_NAME,
          id
        );
        updateData.tiles = imageProcessResult.tiles;
        isLocalUpdateNeeded = true;
      } catch (imageError) {
        console.error('Base64 images uploading failed:', {
          boardId: id,
          error: imageError.message,
          tilesCount: updateData.tiles.length
        });
      }
    }
    
    assignSchemaFields(board, updateData);
    board.lastEdited = moment().format();
    
    try {
      const savedBoard = await board.save();
      if (!savedBoard) {
        return res.status(404).json({
          message: 'Unable to find board. board id: ' + id
        });
      }
      
      const response = savedBoard.toJSON();
      response.isLocalUpdateNeeded = isLocalUpdateNeeded;
      
      return res.status(200).json(response);
    } catch (err) {
      return res.status(500).json({
        message: 'Error saving board. ',
        error: err.message
      });
    }
    
  } catch (err) {
    return res.status(500).json({
      message: 'Error updating board. ',
      error: err.message
    });
  }
}

function reportPublicBoard(req,res){
  nev.sendReportEmail(req.body,function(err, info) {
    if (err) {
      return res.status(500).json({
        message: 'ERROR: sending report email FAILED ' + info
      });
    }
    return res.status(200).json({message: 'Email sent successfuly'});
  });
}

async function getCbuilderBoard(req, res) {
  const id = req.swagger.params.id.value;
  try {
    const board = await getCbuilderBoardbyId(id);
    if (!board) {
      return res.status(404).json({
        message: 'Cbuilder Board not found. Board Id: ' + id
      });
    }
    if (!req.user.isAdmin && req.auth.email !== board.email) {
      return res.status(401).json({
        message: 'You are not authorized to get this board.'
      });
    }
    const newBoard = new Board(board);
    return res.status(200).json(newBoard.toJSON());
  } catch (err) {
    return res.status(500).json({
      message: 'Error getting Cbuilder Board ',
      error: err.message
    });
  }
}