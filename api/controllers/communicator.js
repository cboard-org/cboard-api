const { paginatedResponse } = require('../helpers/response');
const { getORQuery } = require('../helpers/query');
const { assignSchemaFields } = require('../helpers/document');
const Communicator = require('../models/Communicator');
const { canAccessCommunicator } = require('../helpers/auth');

module.exports = {
  createCommunicator: createCommunicator,
  listCommunicators: listCommunicators,
  getCommunicator: getCommunicator,
  updateCommunicator: updateCommunicator,
  removeCommunicator: removeCommunicator,
  getCommunicatorsEmail: getCommunicatorsEmail
};

function communicatorCreatePayload(savedCommunicator) {
  return {
    success: 1,
    id: savedCommunicator._id,
    communicator: {
      id: savedCommunicator._id,
      name: savedCommunicator.name,
      author: savedCommunicator.author,
      email: savedCommunicator.email,
      description: savedCommunicator.description,
      rootBoard: savedCommunicator.rootBoard,
      boards: savedCommunicator.boards,
      defaultBoardsIncluded: savedCommunicator.defaultBoardsIncluded,
      lastEdited: savedCommunicator.lastEdited,
    },
    message: 'Communicator saved successfully'
  };
}

async function createCommunicator(req, res) {
  const email = req.user.isAdmin ? req.body.email : req.user.email;
  try {
    const existingCommunicator = await Communicator.findOne({ email })
      .sort({ createdAt: -1, _id: -1 })
      .exec();
    if (existingCommunicator) {
      return res
        .status(200)
        .json(communicatorCreatePayload(existingCommunicator));
    }

    const communicator = new Communicator(req.body);
    // Non-admins can only create communicators they own.
    if (!req.user.isAdmin) {
      communicator.email = req.user.email;
    }
    const savedCommunicator = await communicator.save();
    return res.status(200).json(communicatorCreatePayload(savedCommunicator));
  } catch (err) {
    return res.status(409).json({
      message: 'Error saving communicator',
      error: err.message
    });
  }
}

async function listCommunicators(req, res) {
  const { search = '' } = req.query;

  const searchFields = ['name', 'author', 'description', 'email'];
  const query =
    search && search.length ? getORQuery(searchFields, search, true) : {};

  const response = await paginatedResponse(Communicator, { query }, req.query);

  return res.status(200).json(response);
}

async function getCommunicatorsEmail(req, res) {
  const email = req.swagger.params.email.value;

  if (!req.user.isAdmin && req.user.email !== email) {
    return res.status(403).json({
      message: "You are not authorized to get this user's communicators."
    });
  }

  const { search = '' } = req.query;

  const searchFields = ['name', 'author', 'description'];
  const query =
    search && search.length ? getORQuery(searchFields, search, true) : {};

  const response = await paginatedResponse(
    Communicator,
    { query: { ...query, email } },
    req.query
  );

  return res.status(200).json(response);
}

async function getCommunicator(req, res) {
  const id = req.swagger.params.id.value;
  try {
    const communicator = await Communicator.findById(id);
    // 404 instead of 403 for non-owners: the client logs the user out on any 403.
    if (!communicator || !canAccessCommunicator(communicator, req.user)) {
      return res.status(404).json({
        message: `Communicator does not exist. Communicator ID: ${id}`
      });
    }
    return res.status(200).json(communicator);
  } catch (err) {
    return res.status(500).json({
      message: 'Error getting board. ',
      error: err.message
    });
  }
}

async function updateCommunicator(req, res) {
  const id = req.swagger.params.id.value;
  let communicator;
  try {
    communicator = await Communicator.findById(id).exec();
    // 404 instead of 403 for non-owners: the client logs the user out on any 403.
    if (!communicator || !canAccessCommunicator(communicator, req.user)) {
      return res.status(404).json({
        message: `Unable to find communicator. Communicator ID: ${id}`
      });
    }
  } catch (err) {
    return res.status(500).json({
      message: 'Error updating communicator.',
      error: err.message
    });
  }

  // Validate rootBoard is present in boards field
  const rootBoard = req.body.rootBoard || communicator.rootBoard;
  const boards = req.body.boards || communicator.boards;

  if (boards.indexOf(rootBoard) < 0) {
    return res.status(400).json({
      message: `RootBoard '${rootBoard}' does not exist in boards: ${boards.join(
        ', '
      )}`
    });
  }

  const updateData = { ...req.body };
  // Only admins may reassign a communicator to another owner.
  if (!req.user.isAdmin) {
    delete updateData.email;
  }

  assignSchemaFields(communicator, updateData);

  try {
    const dbCommunicator = await communicator.save();
    if (!dbCommunicator) {
      return res.status(404).json({
        message: `Unable to update communicator. Communicator Id: ${id}`
      });
    }

    return res.status(200).json(dbCommunicator);
  } catch (err) {
    return res.status(500).json({
      message: 'Error saving communicator.',
      error: err.message
    });
  }
}

async function removeCommunicator(req, res) {
  const id = req.swagger.params.id.value;
  try {
    const communicator = await Communicator.findByIdAndDelete(id);
    if (!communicator) {
      return res.status(404).json({
        message: 'Communicator not found. Communicator Id: ' + id,
        error: 'Communicator not found.'
      });
    }
    return res.status(200).json(communicator);
  } catch (err) {
    return res.status(404).json({
      message: `Communicator not found. Communicator Id: ${id}`,
      error: err.message
    });
  }
}
