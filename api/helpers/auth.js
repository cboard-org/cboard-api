const jwt = require('jsonwebtoken');
const { google } = require('googleapis');
const config = require('../../config');
const User = require('../models/User');

const { secret: jwtSecret, issuer, expiresIn: jwtExpiresIn } = config.jwt;

const getTokenData = (token) => {
  let data = null;

  try {
    data = jwt.verify(token, jwtSecret);
  } catch {
    // An invalid token leaves data as null.
  }

  return data;
};

const authorizeRequest = (req, { role }) => {
  // These are the scopes/roles defined for the current endpoint
  const currentScopes = req.swagger.operation['x-security-scopes'];

  let isAuthorized = !currentScopes || !currentScopes.length;

  // It has scopes/roles defined?
  if (!isAuthorized) {
    isAuthorized = currentScopes.indexOf(role) >= 0;
  }

  return isAuthorized;
};

const verifyToken = (req, token) => {
  let isValid = false;
  if (token && token.indexOf('Bearer ') == 0) {
    const tokenString = token.split(' ')[1];
    const decodedToken = getTokenData(tokenString);
    const { id, email, issuer } = decodedToken || {};
    if (id && email && issuer && issuer === config.jwt.issuer) {
      isValid = true;
      req.auth = decodedToken;
    }
  }

  return isValid;
};

const issueToken = ({ email, id }) => {
  return jwt.sign({ email, id, issuer }, jwtSecret, { expiresIn: jwtExpiresIn });
};

const getAuthDataFromReq = (req) => {
  const reqToken = req.get('Authorization');
  const tokenString = reqToken.split(' ')[1];
  const decodedToken = getTokenData(tokenString);
  const requestedBy = decodedToken?.id;
  if (!reqToken || !decodedToken)
    return {
      requestedBy: null,
      isAdmin: false,
    };
  return {
    requestedBy,
    isAdmin: req.user.id == requestedBy && req.user.isAdmin,
  };
};

// Resolves the caller on endpoints without a swagger security block.
// Returns null when the token is missing or invalid, or the user no longer exists.
const getOptionalUser = async (req) => {
  if (!verifyToken(req, req.get('Authorization'))) return null;
  return (await User.getById(req.auth.id)) || null;
};

// Ownership is email-based until boards and communicators store a userId.
const isOwnerOrAdmin = (resource, user) =>
  !!user && (user.isAdmin || (!!resource.email && user.email === resource.email));

const canAccessBoard = isOwnerOrAdmin;
const canAccessCommunicator = isOwnerOrAdmin;

async function gapiAuth() {
  try {
    const scopes = ['https://www.googleapis.com/auth/androidpublisher'];
    const auth = new google.auth.GoogleAuth({
      keyFile: config.GOOGLE_PLAY_CREDENTIALS,
      scopes: scopes
    });
    const authClient = await auth.getClient();
    google.options({ auth: authClient });
  } catch (error) {
    console.error('error during Google API auth', error)
  }
}


module.exports = {
  getTokenData,
  authorizeRequest,
  verifyToken,
  issueToken,
  getAuthDataFromReq,
  getOptionalUser,
  canAccessBoard,
  canAccessCommunicator,
  gapiAuth
};
